from __future__ import annotations

import asyncio
import base64
import io
import json
import os

# Must be set before importing torch so PyTorch's caching allocator uses expandable segments over multi-hour runs.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

import re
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
SESSION_VOICES_DIR = Path(os.environ.get("QWEN_SESSION_VOICES_DIR", "/tmp/sera_session_voices"))
MAX_SESSION_VOICES = 3
DEFAULT_VOICE_FALLBACK = "hutao_jp_warm"
MODEL_ID = os.environ.get("QWEN_TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-Base")
HF_CACHE_DIR = Path(os.environ.get("HF_HOME", str(BASE_DIR / "models" / "qwen3-tts")))
STREAM_CHUNK_SIZE = int(os.environ.get("QWEN_STREAM_CHUNK_SIZE", "8"))
# Conservative anti-EOS-miss decoding & trailing-silence safeguards (12 Hz token rate)
TTS_TEMPERATURE = float(os.environ.get("QWEN_TTS_TEMPERATURE", "0.75"))
TTS_TOP_P = float(os.environ.get("QWEN_TTS_TOP_P", "0.90"))
TTS_REPETITION_PENALTY = float(os.environ.get("QWEN_TTS_REPETITION_PENALTY", "1.18"))
TRAILING_SILENCE_RMS = 0.008
SPEECH_ACTIVE_RMS = 0.015
MAX_TRAILING_SILENT_CHUNKS = 2


def _estimate_max_new_tokens(text: str) -> int:
    """Computes a generous yet bounded 12 Hz token budget so Qwen3-TTS never enters an EOS-miss babble loop."""
    clean_len = len(text.strip())
    # Allow relaxed Spanish pacing (~7.5 chars/sec) plus generous 1.8s natural pause margin
    est_sec = max(2.2, (clean_len / 7.5) + 1.8)
    tokens = int(est_sec * 12)
    return max(26, min(360, tokens))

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

_SAFE_VOICE_ID_RE = re.compile(r"[^a-zA-Z0-9_-]+")

model: FasterQwen3TTS | None = None
active_voice_id: str = DEFAULT_VOICE_FALLBACK
active_ref_wav: str = ""
active_ref_text: str = ""
voices_registry: dict[str, tuple[str, str]] = {}
builtin_voice_ids: set[str] = set()
session_voice_ids: list[str] = []
registry_lock = threading.Lock()
synth_lock = threading.Lock()


class SynthesizeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    voice: str = Field(default=DEFAULT_VOICE_FALLBACK)
    lang: str = Field(default="es")
    speed: float = Field(default=1.0, ge=0.5, le=2.0)


class RegisterVoiceRequest(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    wavBase64: str = Field(..., min_length=16)
    transcript: str = Field(..., min_length=1, max_length=1000)


def _resolve_voice(requested_id: str) -> tuple[str, str, str]:
    key = (requested_id or "").strip()
    with registry_lock:
        if key and key in voices_registry:
            wav_path, ref_text = voices_registry[key]
            return key, wav_path, ref_text
        return active_voice_id, active_ref_wav, active_ref_text


def _evict_prompt_cache_for_wav(wav_path: str) -> None:
    if model is None:
        return
    cache = getattr(model, "_voice_prompt_cache", None)
    if not isinstance(cache, dict):
        return
    stale_keys = [k for k in list(cache.keys()) if isinstance(k, tuple) and len(k) > 0 and str(k[0]) == wav_path]
    for k in stale_keys:
        cache.pop(k, None)


def encode_wav_pcm16(audio: np.ndarray, sample_rate: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, audio, sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global model, active_voice_id, active_ref_wav, active_ref_text

    os.environ["HF_HOME"] = str(HF_CACHE_DIR)
    HF_CACHE_DIR.mkdir(parents=True, exist_ok=True)

    # Clean stale ephemeral session voices on startup so reloads/restarts stay clean
    if SESSION_VOICES_DIR.exists():
        for old_wav in SESSION_VOICES_DIR.glob("*.wav"):
            try:
                old_wav.unlink()
            except OSError:
                pass
    SESSION_VOICES_DIR.mkdir(parents=True, exist_ok=True)

    manifest_path = VOICES_DIR / "manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError(f"Voice manifest missing at {manifest_path}")

    entries = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not entries:
        raise RuntimeError("Voice manifest is empty")

    with registry_lock:
        voices_registry.clear()
        builtin_voice_ids.clear()
        for item in entries:
            vid = str(item.get("id") or "").strip()
            vfile = VOICES_DIR / str(item.get("file") or "")
            vtxt = str(item.get("transcript") or "").strip()
            if vid and vfile.is_file() and vtxt:
                voices_registry[vid] = (str(vfile), vtxt)
                builtin_voice_ids.add(vid)

    requested = os.environ.get("TTS_VOICE", DEFAULT_VOICE_FALLBACK).strip() or DEFAULT_VOICE_FALLBACK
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

    # Capture CUDA graphs & cache default reference voice features at startup
    for _ in model.generate_voice_clone_streaming(
        text="Hola.",
        language="Spanish",
        ref_audio=active_ref_wav,
        ref_text=active_ref_text,
        max_new_tokens=32,
        temperature=TTS_TEMPERATURE,
        top_p=TTS_TOP_P,
        repetition_penalty=TTS_REPETITION_PENALTY,
        chunk_size=STREAM_CHUNK_SIZE,
    ):
        pass

    elapsed_ms = (time.perf_counter() - t0) * 1000
    print(
        f"[qwen-tts-worker] FasterQwen3TTS ready (voice={active_voice_id}, catalog={len(voices_registry)}, chunk={STREAM_CHUNK_SIZE}) in {elapsed_ms:.0f} ms",
        flush=True,
    )
    yield


app = FastAPI(title="AGI-Sera FasterQwen3TTS 0.6B Streaming Worker", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, object]:
    with registry_lock:
        session_count = len(session_voice_ids)
    return {
        "status": "ok" if model is not None else "loading",
        "engine": "faster-qwen3-tts",
        "model": MODEL_ID,
        "device": "cuda" if torch.cuda.is_available() else "cpu",
        "voice": active_voice_id,
        "sessionVoices": session_count,
    }


@app.post("/voices/register")
def register_voice(req: RegisterVoiceRequest) -> dict[str, object]:
    """Registers an ephemeral in-session cloned voice in /tmp and warms its prompt cache (~150-250ms, 0 extra VRAM)."""
    if model is None:
        raise HTTPException(status_code=503, detail="FasterQwen3TTS engine not ready")

    safe_id = _SAFE_VOICE_ID_RE.sub("_", req.id.strip()).strip("_")
    if not safe_id:
        raise HTTPException(status_code=400, detail="Invalid voice id")
    with registry_lock:
        if safe_id in builtin_voice_ids:
            raise HTTPException(status_code=400, detail="Cannot overwrite built-in voice id")
    transcript = req.transcript.strip()
    if not transcript:
        raise HTTPException(status_code=400, detail="Transcript must not be empty")

    try:
        raw_wav = base64.b64decode(req.wavBase64, validate=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid wavBase64: {exc}") from exc

    try:
        audio, sr = sf.read(io.BytesIO(raw_wav), dtype="float32")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid WAV audio: {exc}") from exc

    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    duration_s = float(len(audio)) / float(max(1, sr))
    if duration_s < 0.8 or duration_s > 16.0:
        raise HTTPException(status_code=400, detail=f"Voice clip duration out of range ({duration_s:.2f}s)")

    SESSION_VOICES_DIR.mkdir(parents=True, exist_ok=True)
    out_path = SESSION_VOICES_DIR / f"{safe_id}.wav"
    out_str = str(out_path)

    # Hold synth_lock across WAV write, prompt-cache warmup, registry swap, and old-voice eviction/unlink
    # so concurrent /synthesize calls NEVER race on _voice_prompt_cache or read a half-written/unlinked WAV!
    t0 = time.perf_counter()
    with synth_lock:
        try:
            sf.write(out_str, audio, sr, format="WAV", subtype="PCM_16")
            _evict_prompt_cache_for_wav(out_str)
            for _ in model.generate_voice_clone_streaming(
                text="Hola.",
                language="Spanish",
                ref_audio=out_str,
                ref_text=transcript,
                chunk_size=STREAM_CHUNK_SIZE,
            ):
                break
        except torch.cuda.OutOfMemoryError as exc:
            try:
                out_path.unlink(missing_ok=True)
            except OSError:
                pass
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            raise HTTPException(status_code=503, detail=f"GPU out of memory registering voice: {exc}") from exc
        except Exception:
            try:
                out_path.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        warm_ms = (time.perf_counter() - t0) * 1000.0

        with registry_lock:
            voices_registry[safe_id] = (out_str, transcript)
            if safe_id in session_voice_ids:
                session_voice_ids.remove(safe_id)
            session_voice_ids.append(safe_id)

            evicted_wavs: list[str] = []
            while len(session_voice_ids) > MAX_SESSION_VOICES:
                evict_id = session_voice_ids.pop(0)
                evicted = voices_registry.pop(evict_id, None)
                if evicted is not None:
                    evicted_wavs.append(evicted[0])
            active_session_count = len(session_voice_ids)

        for evict_wav in evicted_wavs:
            _evict_prompt_cache_for_wav(evict_wav)
            try:
                Path(evict_wav).unlink(missing_ok=True)
            except OSError:
                pass
        # Release cached VRAM only on voice eviction (never on the hot synthesis path where CUDA Graphs live).
        if evicted_wavs and torch.cuda.is_available():
            torch.cuda.empty_cache()

    print(
        f"[qwen-tts-worker] Registered ephemeral voice id={safe_id} dur={duration_s:.2f}s warm={warm_ms:.0f}ms active_session={active_session_count}",
        flush=True,
    )
    return {
        "ok": True,
        "voiceId": safe_id,
        "durationSec": round(duration_s, 2),
        "warmMs": round(warm_ms, 1),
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
    max_tokens = _estimate_max_new_tokens(text)
    with synth_lock:
        resolved_id, ref_wav, ref_text = _resolve_voice(req.voice)
        try:
            wavs, sample_rate = model.generate_voice_clone(
                text=text,
                language=language,
                ref_audio=ref_wav,
                ref_text=ref_text,
                max_new_tokens=max_tokens,
                temperature=TTS_TEMPERATURE,
                top_p=TTS_TOP_P,
                repetition_penalty=TTS_REPETITION_PENALTY,
            )
        except torch.cuda.OutOfMemoryError as exc:
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            raise HTTPException(status_code=503, detail=f"GPU out of memory during synthesis: {exc}") from exc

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
            "X-Voice-Id": resolved_id,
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
    resolved_id, _, _ = _resolve_voice(req.voice)
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[bytes | Exception | None] = asyncio.Queue(maxsize=16)
    cancel_event = threading.Event()

    def push_safe(item: bytes | Exception | None) -> bool:
        """Bounded, shutdown-safe queue push with backpressure if the HTTP client stalls."""
        try:
            fut = asyncio.run_coroutine_threadsafe(queue.put(item), loop)
            while not cancel_event.is_set():
                try:
                    fut.result(timeout=0.25)
                    return True
                except TimeoutError:
                    continue
            fut.cancel()
            return False
        except RuntimeError:
            return False

    def producer() -> None:
        t0 = time.perf_counter()
        pending: tuple[bytes, float] | None = None
        max_tokens = _estimate_max_new_tokens(text)
        speech_started = False
        trailing_silent_chunks = 0
        try:
            with synth_lock:
                if cancel_event.is_set():
                    return
                # Re-resolve inside synth_lock so an evicted ephemeral voice cleanly falls back to default
                _, ref_wav, ref_text = _resolve_voice(req.voice)
                for audio_chunk, sr, _timing in model.generate_voice_clone_streaming(
                    text=text,
                    language=language,
                    ref_audio=ref_wav,
                    ref_text=ref_text,
                    max_new_tokens=max_tokens,
                    temperature=TTS_TEMPERATURE,
                    top_p=TTS_TOP_P,
                    repetition_penalty=TTS_REPETITION_PENALTY,
                    chunk_size=STREAM_CHUNK_SIZE,
                ):
                    if cancel_event.is_set():
                        return
                    if len(audio_chunk) == 0:
                        continue

                    chunk_arr = np.asarray(audio_chunk, dtype=np.float32)
                    chunk_rms = float(np.sqrt(np.mean(np.square(chunk_arr)))) if chunk_arr.size else 0.0
                    if chunk_rms >= SPEECH_ACTIVE_RMS:
                        speech_started = True
                        trailing_silent_chunks = 0
                    elif speech_started and chunk_rms < TRAILING_SILENCE_RMS:
                        trailing_silent_chunks += 1
                        if trailing_silent_chunks >= MAX_TRAILING_SILENT_CHUNKS:
                            break

                    wav_bytes = encode_wav_pcm16(audio_chunk, sr)
                    elapsed_ms = (time.perf_counter() - t0) * 1000.0

                    # Emit previous pending chunk as non-final now that we know another chunk follows
                    if pending is not None:
                        prev_wav, prev_ms = pending
                        frame = struct.pack(">IBf", len(prev_wav), 0, prev_ms) + prev_wav
                        if not push_safe(frame):
                            return
                    pending = (wav_bytes, elapsed_ms)

                if pending is not None and not cancel_event.is_set():
                    last_wav, last_ms = pending
                    frame = struct.pack(">IBf", len(last_wav), 1, last_ms) + last_wav
                    push_safe(frame)
        except torch.cuda.OutOfMemoryError as exc:
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            push_safe(exc)
        except Exception as exc:
            push_safe(exc)
        finally:
            try:
                loop.call_soon_threadsafe(queue.put_nowait, None)
            except (RuntimeError, asyncio.QueueFull):
                pass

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
            "X-Voice-Id": resolved_id,
            "Cache-Control": "no-cache",
        },
    )


if __name__ == "__main__":
    port = int(os.environ.get("QWEN_TTS_PORT", "8002"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
