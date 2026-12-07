"""FastAPI app: CORS, health check and the multipart -> SSE analysis endpoint."""

from __future__ import annotations

import asyncio
import logging
import os
import time

from dotenv import load_dotenv

load_dotenv()

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from sse_starlette.sse import EventSourceResponse  # noqa: E402

from .media_processor import MediaError, prepare_audio, process_image  # noqa: E402
from .multimodal_engine import analyze_stream, get_settings  # noqa: E402

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
log = logging.getLogger("grounding.api")

ALLOWED_IMAGE_TYPES = {"image/png", "image/jpeg", "image/jpg", "image/webp"}

app = FastAPI(
    title="Multimodal Grounding API",
    version="1.0.0",
    description="Image + voice in, streamed analysis text and bounding boxes out (SSE).",
)

origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:3000").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_origin_regex=os.getenv("CORS_ORIGIN_REGEX") or None,  # e.g. https://.*\.vercel\.app
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict:
    s = get_settings()
    return {"status": "ok", "provider": s.provider, "model": s.vlm_model, "mock": s.mock}


@app.post("/api/analyze")
async def analyze(
    request: Request,
    image: UploadFile = File(..., description="PNG / JPEG / WEBP image"),
    audio: UploadFile | None = File(None, description="Optional voice query (webm/wav/mp3/m4a)"),
    query: str | None = Form(None, description="Optional typed query"),
) -> EventSourceResponse:
    if image.content_type and image.content_type.lower() not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=415, detail=f"Unsupported image type {image.content_type}")

    # Read the uploads NOW. FastAPI closes UploadFile objects once this handler
    # returns, which is before the streaming generator below starts running.
    t_pre = time.perf_counter()
    image_bytes = await image.read()
    audio_bytes = await audio.read() if audio is not None else b""

    try:
        # Pillow is CPU-bound: run it off the event loop.
        processed = await asyncio.to_thread(process_image, image_bytes)
        audio_payload = (
            prepare_audio(audio_bytes, audio.content_type, audio.filename) if audio is not None and audio_bytes else None
        )
    except MediaError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    finally:
        del image_bytes  # drop the full-resolution original as early as possible
    preprocess_ms = (time.perf_counter() - t_pre) * 1000

    async def event_source():
        async for event in analyze_stream(processed, query, audio_payload, preprocess_ms=preprocess_ms):
            if await request.is_disconnected():
                log.info("Client went away; stopping stream.")
                break
            yield event.to_sse()

    return EventSourceResponse(
        event_source(),
        ping=15,
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("src.main:app", host="0.0.0.0", port=int(os.getenv("PORT", "8000")), reload=True)
