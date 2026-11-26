from __future__ import annotations

import asyncio
from collections import deque
from contextlib import asynccontextmanager
import ctypes
import json
import os
from pathlib import Path
import time

import numpy as np


def _preload_cuda_libs() -> None:
    """Preload pip-installed NVIDIA cuBLAS/cuDNN shared libs so CTranslate2 finds CUDA cleanly."""
    for pkg in ("nvidia.cublas.lib", "nvidia.cudnn.lib"):
        try:
            mod = __import__(pkg, fromlist=["__path__"])
            for base in getattr(mod, "__path__", []):
                for so_path in sorted(Path(base).glob("*.so*")):
                    if so_path.is_file():
                        try:
                            ctypes.CDLL(str(so_path), mode=ctypes.RTLD_GLOBAL)
                        except OSError:
                            pass
        except ImportError:
            pass


_preload_cuda_libs()

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from faster_whisper import WhisperModel
from faster_whisper.vad import get_vad_model
import uvicorn

STT_HOST = os.getenv("STT_HOST", "127.0.0.1")
STT_PORT = int(os.getenv("STT_PORT", "8004"))
STT_MODEL_NAME = os.getenv("STT_MODEL", "large-v3-turbo")
STT_COMPUTE_TYPE = os.getenv("STT_COMPUTE_TYPE", "int8")
STT_LANGUAGE = os.getenv("STT_LANGUAGE", "es")
STT_INITIAL_PROMPT = os.getenv(
    "STT_INITIAL_PROMPT",
    "Conversación natural en español con Sera. Preguntas como cómo, qué, cuándo, por qué.",
)
MODELS_DIR = Path(__file__).resolve().parents[2] / "models" / "stt"

SAMPLE_RATE = 16000
VAD_WINDOW_SAMPLES = 512   # 32 ms at 16 kHz (exact Silero VAD v6 frame size)
PRE_ROLL_FRAMES = 24       # 768 ms continuous ring buffer -> never clips initial words ("cómo", "qué")
ONSET_PROB = 0.36          # Sensitive enough for soft initial consonants
OFFSET_PROB = 0.28         # Hysteresis release threshold
ONSET_FRAMES = 2           # 64 ms continuous speech onset
MIN_ACTIVE_FRAMES = 7      # >= 224 ms total human speech frames rejects sharp knocks/claps
END_SILENCE_FRAMES = 24    # 768 ms natural end-of-utterance pause
PARTIAL_INTERVAL_S = 0.38
MIN_PARTIAL_SAMPLES = int(SAMPLE_RATE * 0.42)
MAX_UTTERANCE_SAMPLES = int(SAMPLE_RATE * 18.0)
LEAD_PAD = np.zeros(int(SAMPLE_RATE * 0.20), dtype=np.float32)
TRAIL_PAD = np.zeros(int(SAMPLE_RATE * 0.12), dtype=np.float32)


class STTEngine:
    def __init__(self) -> None:
        self.ready = False
        self.error = ""
        self.device = "cuda"
        self.model: WhisperModel | None = None
        self._transcribe_lock = asyncio.Lock()

    def load(self) -> None:
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        try:
            print(f"[stt-worker] loading Silero VAD + faster-whisper ({STT_MODEL_NAME}, {STT_COMPUTE_TYPE})...")
            _ = get_vad_model()
            try:
                self.model = WhisperModel(
                    STT_MODEL_NAME,
                    device="cuda",
                    compute_type=STT_COMPUTE_TYPE,
                    download_root=str(MODELS_DIR),
                )
                self.device = "cuda"
            except Exception as cuda_exc:
                print(f"[stt-worker] CUDA init failed ({cuda_exc}), falling back to CPU int8...")
                self.model = WhisperModel(
                    STT_MODEL_NAME,
                    device="cpu",
                    compute_type="int8",
                    download_root=str(MODELS_DIR),
                )
                self.device = "cpu"
            self.ready = True
            self.error = ""
            print(f"[stt-worker] ready on {self.device} ({STT_MODEL_NAME} / {STT_COMPUTE_TYPE})")
        except Exception as exc:
            self.error = str(exc)
            print(f"[stt-worker] ERROR loading STT model: {exc}")

    def transcribe_sync(self, audio_f32: np.ndarray, is_final: bool) -> str:
        if not self.ready or self.model is None or audio_f32.size < int(SAMPLE_RATE * 0.2):
            return ""
        # Prepend 200ms silence pad so Whisper's mel encoder never swallows the very first word
        padded = np.concatenate([LEAD_PAD, audio_f32, TRAIL_PAD])
        segments, _info = self.model.transcribe(
            padded,
            language=STT_LANGUAGE,
            initial_prompt=STT_INITIAL_PROMPT,
            beam_size=2 if is_final else 1,
            best_of=1,
            temperature=0.0,
            condition_on_previous_text=False,
            no_speech_threshold=0.62,
            log_prob_threshold=-1.0,
            compression_ratio_threshold=2.2,
            vad_filter=False,
        )
        parts = [seg.text.strip() for seg in segments if seg.text and seg.text.strip()]
        return " ".join(parts).strip()

    async def transcribe(self, audio_f32: np.ndarray, is_final: bool) -> str:
        async with self._transcribe_lock:
            return await asyncio.to_thread(self.transcribe_sync, audio_f32, is_final)


engine = STTEngine()


class StreamingSileroVAD:
    """Stateful per-connection Silero VAD v6 (ONNX, 32ms @ 16kHz, 576-sample context+frame input)."""

    def __init__(self) -> None:
        self._vad = get_vad_model()
        self._h = np.zeros((1, 1, 128), dtype=np.float32)
        self._c = np.zeros((1, 1, 128), dtype=np.float32)
        self._context = np.zeros((1, 64), dtype=np.float32)

    def reset(self) -> None:
        self._h.fill(0.0)
        self._c.fill(0.0)
        self._context.fill(0.0)

    def prob(self, chunk_512: np.ndarray) -> float:
        x = chunk_512.reshape(1, VAD_WINDOW_SAMPLES).astype(np.float32, copy=False)
        inp = np.concatenate([self._context, x], axis=1)
        probs, next_h, next_c = self._vad.session.run(
            None,
            {
                "input": inp,
                "h": self._h,
                "c": self._c,
            },
        )
        self._h = next_h
        self._c = next_c
        self._context = x[:, -64:].copy()
        return float(np.asarray(probs).reshape(-1)[0])


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await asyncio.to_thread(engine.load)
    yield


app = FastAPI(title="AGI-Sera Streaming STT Worker", lifespan=lifespan)


@app.get("/health")
async def health():
    return JSONResponse(
        {
            "status": "ok" if engine.ready else "loading",
            "ready": engine.ready,
            "model": STT_MODEL_NAME,
            "computeType": STT_COMPUTE_TYPE,
            "device": engine.device,
            "error": engine.error or None,
        }
    )


@app.websocket("/ws/transcribe")
async def ws_transcribe(ws: WebSocket):
    await ws.accept()
    vad = StreamingSileroVAD()

    sample_remainder = np.zeros(0, dtype=np.float32)
    pre_roll: deque[np.ndarray] = deque(maxlen=PRE_ROLL_FRAMES)
    speech_chunks: list[np.ndarray] = []
    speech_samples = 0
    active_speech_frames = 0

    in_speech = False
    onset_streak = 0
    silence_streak = 0
    last_partial_ts = 0.0
    last_partial_text = ""

    # Race-safe JEV "wait_more" support: even if user resumed speaking during JEV's ~470ms RTT,
    # pending_prefix merges seamlessly onto the active utterance!
    pending_prefix = ""
    pending_deadline = 0.0

    def reset_utterance() -> None:
        nonlocal speech_chunks, speech_samples, active_speech_frames, in_speech, onset_streak, silence_streak, last_partial_text
        speech_chunks = []
        speech_samples = 0
        active_speech_frames = 0
        in_speech = False
        onset_streak = 0
        silence_streak = 0
        last_partial_text = ""

    def combine_text(text: str) -> str:
        clean = text.strip()
        if not pending_prefix:
            return clean
        if not clean:
            return pending_prefix
        # Avoid duplicate prefix if Whisper already captured overlapping words
        if clean.lower().startswith(pending_prefix.lower()):
            return clean
        return f"{pending_prefix} {clean}".strip()

    try:
        while True:
            message = await ws.receive()
            if message["type"] == "websocket.disconnect":
                break

            if message.get("text") is not None:
                try:
                    ctrl = json.loads(message["text"])
                except json.JSONDecodeError:
                    continue
                ctype = ctrl.get("type")
                if ctype == "clear":
                    pending_prefix = ""
                    pending_deadline = 0.0
                    reset_utterance()
                    vad.reset()
                elif ctype == "keep_listening":
                    prefix = str(ctrl.get("prefix", "")).strip()
                    if prefix:
                        pending_prefix = prefix
                        # If user already started speaking again while JEV was judging, don't expire!
                        pending_deadline = 0.0 if in_speech else (time.monotonic() + 2.0)
                continue

            raw_bytes = message.get("bytes")
            if not raw_bytes:
                continue

            pcm16 = np.frombuffer(raw_bytes, dtype=np.int16)
            if pcm16.size == 0:
                continue

            audio_f32 = pcm16.astype(np.float32) * (1.0 / 32768.0)
            if sample_remainder.size > 0:
                audio_f32 = np.concatenate([sample_remainder, audio_f32])

            offset = 0
            n_samples = audio_f32.size
            while offset + VAD_WINDOW_SAMPLES <= n_samples:
                frame = audio_f32[offset : offset + VAD_WINDOW_SAMPLES]
                offset += VAD_WINDOW_SAMPLES

                prob = vad.prob(frame)
                now = time.monotonic()

                # Flush wait_more prefix automatically if user remained silent past 2.0s grace window
                if not in_speech and pending_prefix and pending_deadline > 0.0 and now >= pending_deadline:
                    flushed = pending_prefix
                    pending_prefix = ""
                    pending_deadline = 0.0
                    await ws.send_json(
                        {
                            "type": "final",
                            "text": flushed,
                            "speechMs": 1200,
                            "silenceMs": 2000,
                            "forcedCommit": True,
                        }
                    )

                if not in_speech:
                    pre_roll.append(frame)
                    if prob >= ONSET_PROB:
                        onset_streak += 1
                        if onset_streak >= ONSET_FRAMES:
                            in_speech = True
                            silence_streak = 0
                            active_speech_frames = onset_streak
                            speech_chunks = list(pre_roll)
                            speech_samples = sum(c.size for c in speech_chunks)
                            last_partial_ts = now
                            last_partial_text = ""
                            if pending_deadline > 0.0:
                                pending_deadline = 0.0
                            await ws.send_json({"type": "speech_start"})
                    else:
                        onset_streak = 0
                else:
                    speech_chunks.append(frame)
                    speech_samples += frame.size
                    pre_roll.append(frame)

                    if prob >= OFFSET_PROB:
                        active_speech_frames += 1
                        silence_streak = 0
                    else:
                        silence_streak += 1

                    # Emit live partial transcripts while speaking
                    if (
                        active_speech_frames >= MIN_ACTIVE_FRAMES
                        and speech_samples >= MIN_PARTIAL_SAMPLES
                        and (now - last_partial_ts) >= PARTIAL_INTERVAL_S
                        and silence_streak < END_SILENCE_FRAMES
                    ):
                        last_partial_ts = now
                        buf = np.concatenate(speech_chunks)
                        partial = combine_text(await engine.transcribe(buf, is_final=False))
                        if partial and partial != last_partial_text:
                            last_partial_text = partial
                            await ws.send_json(
                                {
                                    "type": "partial",
                                    "text": partial,
                                    "speechMs": active_speech_frames * 32,
                                }
                            )

                    # Finalize utterance after natural pause or max duration cap
                    if silence_streak >= END_SILENCE_FRAMES or speech_samples >= MAX_UTTERANCE_SAMPLES:
                        valid_speech = active_speech_frames >= MIN_ACTIVE_FRAMES
                        buf = np.concatenate(speech_chunks) if valid_speech else np.zeros(0, dtype=np.float32)
                        speech_ms = active_speech_frames * 32
                        silence_ms = silence_streak * 32
                        reset_utterance()

                        if not valid_speech:
                            # Short non-speech impulse (< 224ms) -> ignore silently without touching Whisper
                            continue

                        final_raw = await engine.transcribe(buf, is_final=True)
                        final_text = combine_text(final_raw)
                        pending_prefix = ""
                        pending_deadline = 0.0

                        await ws.send_json(
                            {
                                "type": "final",
                                "text": final_text,
                                "speechMs": speech_ms,
                                "silenceMs": silence_ms,
                                "forcedCommit": False,
                            }
                        )

            sample_remainder = audio_f32[offset:] if offset < n_samples else np.zeros(0, dtype=np.float32)

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        print(f"[stt-worker] ws session ended: {exc}")


if __name__ == "__main__":
    uvicorn.run(app, host=STT_HOST, port=STT_PORT, log_level="info")
