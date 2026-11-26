from __future__ import annotations

import asyncio
import io
import json
import os
import struct
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
import torch
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from faster_qwen3_tts import FasterQwen3TTS
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parents[2]
VOICES_DIR = Path(os.environ.get("QWEN_VOICES_DIR", str(BASE_DIR / "models" / "voices")))
MODEL_ID = os.environ.get("QWEN_TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-Base")
HF_CACHE_DIR = Path(os.environ.get("HF_HOME", str(BASE_DIR / "models" / "qwen3-tts")))
STREAM_CHUNK_SIZE = int(os.environ.get("QWEN_STREAM_CHUNK_SIZE", "8"))

LANG_MAP = {
    "es": "Spanish",
    "spanish": "Spanish",
    "en": "English",
    "english": "English",
    "fr": "French",
    "de": "German",
    "it": "Italian",
    "pt": "Portuguese",
    "ja": "Japanese",
    "zh": "Chinese",
}

model: FasterQwen3TTS | None = None
active_voice_id: str = "hutao_p6"
active_ref_wav: str = ""
active_ref_text: str = ""
synth_lock = threading.Lock()


class SynthesizeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    voice: str = Field(default="hutao_p6")
    lang: str = Field(default="es")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)


def encode_wav_pcm16(audio: np.ndarray, sample_rate: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, audio, sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global model, active_voice_id, active_ref_wav, active_ref_text

    os.environ["HF_HOME"] = str(HF_CACHE_DIR)
    HF_CACHE_DIR.mkdir(parents=True, exist_ok=True)

    manifest_path = VOICES_DIR / "manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError(f"Voice manifest missing at {manifest_path}")

    entries = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not entries:
        raise RuntimeError("Voice manifest is empty")

    requested = os.environ.get("TTS_VOICE", "hutao_p6")
    entry = next((v for v in entries if v["id"] == requested), entries[0])
    active_voice_id = entry["id"]
    wav_path = VOICES_DIR / entry["file"]
    if not wav_path.is_file():
        raise RuntimeError(f"Reference WAV missing: {wav_path}")

    active_ref_wav = str(wav_path)
    active_ref_text = entry["transcript"]

    t0 = time.perf_counter()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device == "cuda" else torch.float32

    print(
        f"[qwen-tts-worker] Loading FasterQwen3TTS ({MODEL_ID}) on {device} ({dtype})...",
        flush=True,
    )
    model = FasterQwen3TTS.from_pretrained(
        MODEL_ID,
        device=device,
        dtype=dtype,
        attn_implementation="sdpa",
    )

    # Capture CUDA graphs & cache reference voice features at startup
    for _ in model.generate_voice_clone_streaming(
        text="Hola.",
        language="Spanish",
        ref_audio=active_ref_wav,
        ref_text=active_ref_text,
        chunk_size=STREAM_CHUNK_SIZE,
    ):
        pass

    elapsed_ms = (time.perf_counter() - t0) * 1000
    print(
        f"[qwen-tts-worker] FasterQwen3TTS ready (voice={active_voice_id}, chunk={STREAM_CHUNK_SIZE}) in {elapsed_ms:.0f} ms",
        flush=True,
    )
    yield


app = FastAPI(title="AGI-Sera FasterQwen3TTS 0.6B Streaming Worker", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "ok" if model is not None else "loading",
        "engine": "faster-qwen3-tts",
        "model": MODEL_ID,
        "device": "cuda" if torch.cuda.is_available() else "cpu",
        "voice": active_voice_id,
    }


@app.post("/synthesize")
def synthesize(req: SynthesizeRequest) -> Response:
    if model is None:
        raise HTTPException(status_code=503, detail="FasterQwen3TTS engine not ready")

    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text must not be empty")

    language = LANG_MAP.get(req.lang.lower(), "Spanish")

    t0 = time.perf_counter()
    with synth_lock:
        wavs, sample_rate = model.generate_voice_clone(
            text=text,
            language=language,
            ref_audio=active_ref_wav,
            ref_text=active_ref_text,
        )

    audio = wavs[0]
    wav_bytes = encode_wav_pcm16(audio, sample_rate)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    duration_s = len(audio) / sample_rate if sample_rate > 0 else 0.0

    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={
            "X-Synth-Ms": f"{elapsed_ms:.1f}",
            "X-Audio-Duration": f"{duration_s:.3f}",
            "X-Voice-Id": active_voice_id,
        },
    )


@app.post("/synthesize/stream")
async def synthesize_stream(req: SynthesizeRequest, request: Request) -> StreamingResponse:
    """
    Streams framed WAV chunks as soon as FasterQwen3TTS yields them:
      [4-byte big-endian uint32 payload_len][1-byte flags (bit0=is_final)][4-byte float32 synth_ms][WAV bytes]
    Supports prompt cancellation when client disconnects.
    """
    if model is None:
        raise HTTPException(status_code=503, detail="FasterQwen3TTS engine not ready")

    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text must not be empty")

    language = LANG_MAP.get(req.lang.lower(), "Spanish")
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[bytes | Exception | None] = asyncio.Queue()
    cancel_event = threading.Event()

    def producer() -> None:
        t0 = time.perf_counter()
        pending: tuple[bytes, float] | None = None
        try:
            with synth_lock:
                if cancel_event.is_set():
                    return
                for audio_chunk, sr, _timing in model.generate_voice_clone_streaming(
                    text=text,
                    language=language,
                    ref_audio=active_ref_wav,
                    ref_text=active_ref_text,
                    chunk_size=STREAM_CHUNK_SIZE,
                ):
                    if cancel_event.is_set():
                        return
                    if len(audio_chunk) == 0:
                        continue
                    wav_bytes = encode_wav_pcm16(audio_chunk, sr)
                    elapsed_ms = (time.perf_counter() - t0) * 1000.0

                    # Emit previous pending chunk as non-final now that we know another chunk follows
                    if pending is not None:
                        prev_wav, prev_ms = pending
                        frame = struct.pack(">IBf", len(prev_wav), 0, prev_ms) + prev_wav
                        loop.call_soon_threadsafe(queue.put_nowait, frame)
                    pending = (wav_bytes, elapsed_ms)

                if pending is not None and not cancel_event.is_set():
                    last_wav, last_ms = pending
                    frame = struct.pack(">IBf", len(last_wav), 1, last_ms) + last_wav
                    loop.call_soon_threadsafe(queue.put_nowait, frame)
        except Exception as exc:
            loop.call_soon_threadsafe(queue.put_nowait, exc)
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    worker_thread = threading.Thread(target=producer, daemon=True)
    worker_thread.start()

    async def body_stream():
        try:
            while True:
                if await request.is_disconnected():
                    cancel_event.set()
                    break
                item = await queue.get()
                if item is None:
                    break
                if isinstance(item, Exception):
                    raise item
                yield item
        finally:
            cancel_event.set()

    return StreamingResponse(
        body_stream(),
        media_type="application/octet-stream",
        headers={
            "X-Voice-Id": active_voice_id,
            "Cache-Control": "no-cache",
        },
    )


if __name__ == "__main__":
    port = int(os.environ.get("QWEN_TTS_PORT", "8002"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
