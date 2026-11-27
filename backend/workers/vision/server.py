from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import os

# Configure PyTorch CUDA allocator before importing pipeline/detectors/torch to prevent multi-hour VRAM fragmentation.
os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
import uvicorn

from pipeline import VisionPipeline

VISION_HOST = os.getenv("VISION_HOST", "127.0.0.1")
VISION_PORT = int(os.getenv("VISION_PORT", "8003"))

pipeline = VisionPipeline()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    pipeline.start()
    try:
        yield
    finally:
        pipeline.stop()


app = FastAPI(title="AGI-Sera Vision Worker", lifespan=lifespan)


@app.get("/health")
async def health():
    return JSONResponse(pipeline.get_health())


@app.get("/state")
async def state():
    return JSONResponse(pipeline.get_state())


@app.post("/reset")
async def reset():
    result = await asyncio.to_thread(pipeline.reset)
    return JSONResponse(result)


@app.post("/analyze")
async def analyze(request: Request):
    body = await request.body()
    if not body:
        raise HTTPException(status_code=400, detail="empty frame payload")
    result = await asyncio.to_thread(pipeline.analyze_jpeg, body)
    return JSONResponse(result)


if __name__ == "__main__":
    uvicorn.run(app, host=VISION_HOST, port=VISION_PORT, log_level="info")
