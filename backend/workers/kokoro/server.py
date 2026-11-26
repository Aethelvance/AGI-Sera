from __future__ import annotations

import io
import os
import time
from pathlib import Path

import soundfile as sf
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from kokoro_onnx import Kokoro
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parents[2]
MODELS_DIR = Path(os.environ.get("KOKORO_MODELS_DIR", str(BASE_DIR / "models" / "kokoro")))
MODEL_PATH = MODELS_DIR / "kokoro-v1.0.onnx"
VOICES_PATH = MODELS_DIR / "voices-v1.0.bin"

app = FastAPI(title="AGI-Sera Kokoro-82M Worker")
kokoro_engine: Kokoro | None = None


class SynthesizeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    voice: str = Field(default="ef_dora")
    lang: str = Field(default="es")
    speed: float = Field(default=1.02, ge=0.5, le=2.0)


@app.on_event("startup")
def load_model() -> None:
    global kokoro_engine
    if not MODEL_PATH.is_file() or not VOICES_PATH.is_file():
        raise RuntimeError(
            f"Kokoro model files missing in {MODELS_DIR}. Expected {MODEL_PATH.name} and {VOICES_PATH.name}."
        )
    t0 = time.perf_counter()
    kokoro_engine = Kokoro(str(MODEL_PATH), str(VOICES_PATH))
    # Warmup synthesis so first user request has minimal latency
    kokoro_engine.create("Hola.", voice="ef_dora", speed=1.0, lang="es")
    elapsed_ms = (time.perf_counter() - t0) * 1000
    print(f"[kokoro-worker] Loaded & warmed up in {elapsed_ms:.0f} ms", flush=True)


@app.get("/health")
def health() -> dict[str, object]:
    return {
        "status": "ok" if kokoro_engine is not None else "loading",
        "model": MODEL_PATH.name,
        "default_voice": "ef_dora",
    }


@app.post("/synthesize")
def synthesize(req: SynthesizeRequest) -> Response:
    if kokoro_engine is None:
        raise HTTPException(status_code=503, detail="Kokoro engine not ready")

    text = req.text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text must not be empty")

    t0 = time.perf_counter()
    samples, sample_rate = kokoro_engine.create(
        text,
        voice=req.voice,
        speed=req.speed,
        lang=req.lang,
    )
    buf = io.BytesIO()
    sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
    wav_bytes = buf.getvalue()
    elapsed_ms = (time.perf_counter() - t0) * 1000
    duration_s = len(samples) / sample_rate if sample_rate > 0 else 0.0

    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={
            "X-Synth-Ms": f"{elapsed_ms:.1f}",
            "X-Audio-Duration": f"{duration_s:.3f}",
        },
    )


if __name__ == "__main__":
    port = int(os.environ.get("KOKORO_PORT", "8001"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
