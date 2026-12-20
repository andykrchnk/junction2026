"""Private HTTP boundary for the CubiCasa inference pipeline."""

import asyncio
import hmac
import io
import logging
import time
import secrets
import os
import shutil
import tempfile
import warnings
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from PIL import Image, UnidentifiedImageError
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from adapters import load_adapter

MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS


@asynccontextmanager
async def lifespan(app: FastAPI):
    api_key = os.environ.get("INFERENCE_API_KEY", "")
    if len(api_key) < 32 or not api_key.isascii():
        raise RuntimeError(
            "INFERENCE_API_KEY must contain at least 32 ASCII characters"
        )
    device = os.environ.get("INFERENCE_DEVICE", "auto")
    if device not in {"auto", "cpu", "mps", "cuda"}:
        raise RuntimeError("INFERENCE_DEVICE must be auto, cpu, mps or cuda")
    app.state.api_key = api_key
    local_model = os.environ.get("INFERENCE_LOCAL_MODEL", "cubicasa")
    app.state.local_model = local_model
    try:
        concurrency = int(os.environ.get("INFERENCE_CONCURRENCY", "1"))
    except ValueError:
        raise RuntimeError("INFERENCE_CONCURRENCY must be an integer from 1 to 8") from None
    if not 1 <= concurrency <= 8:
        raise RuntimeError("INFERENCE_CONCURRENCY must be an integer from 1 to 8")
    if local_model == "paddleocr" and concurrency != 1:
        raise RuntimeError("PaddleOCR requires INFERENCE_CONCURRENCY=1")
    app.state.inference_capacity = asyncio.Semaphore(concurrency)
    app.state.segmentor = await run_in_threadpool(
        load_adapter, local_model, None if device == "auto" else device
    )
    yield
    del app.state.segmentor


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def authenticate(request: Request, call_next):
    if request.url.path == "/v1/predictions":
        supplied_key = request.headers.get("x-api-key", "")
        if not hmac.compare_digest(
            supplied_key.encode(), request.app.state.api_key.encode()
        ):
            return JSONResponse({"detail": "Invalid API key"}, status_code=401)
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                too_large = int(content_length) > MAX_UPLOAD_BYTES + 1024 * 1024
            except ValueError:
                return JSONResponse(
                    {"detail": "Invalid Content-Length"}, status_code=400
                )
            if too_large:
                return JSONResponse({"detail": "Upload too large"}, status_code=413)
    return await call_next(request)


@app.get("/health/live")
def live():
    return {"status": "alive"}


@app.get("/health/ready")
def ready(request: Request):
    return {
        "status": "ready",
        "device": request.app.state.segmentor.device,
        "local_model": request.app.state.local_model,
    }


def validate_image(data: bytes) -> None:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if image.format not in {"PNG", "JPEG", "TIFF", "BMP", "WEBP"}:
                    raise HTTPException(415, "Unsupported image format")
                if image.width * image.height > MAX_IMAGE_PIXELS:
                    raise HTTPException(413, "Image exceeds 40 million pixels")
                image.verify()
    except (Image.DecompressionBombWarning, Image.DecompressionBombError) as error:
        raise HTTPException(413, "Image dimensions too large") from error
    except (UnidentifiedImageError, OSError, SyntaxError) as error:
        raise HTTPException(422, "Invalid image") from error


def predict(segmentor, data: bytes, response_format: str):
    validate_image(data)
    directory = Path(tempfile.mkdtemp(prefix="cubicasa-"))
    try:
        source = directory / "drawing.png"
        with Image.open(io.BytesIO(data)) as image:
            image.convert("RGB").save(source)
        summary, output = segmentor.run(
            source, directory / "output", response_format == "zip"
        )
        if response_format == "json":
            return JSONResponse(summary)
        archive_path = directory / "prediction.zip"
        with ZipFile(archive_path, "w", ZIP_DEFLATED) as archive:
            for artifact in output.iterdir():
                archive.write(artifact, artifact.name)
        response = FileResponse(
            archive_path,
            media_type="application/zip",
            filename="prediction.zip",
            background=BackgroundTask(shutil.rmtree, directory),
        )
        directory = None
        return response
    finally:
        if directory is not None:
            shutil.rmtree(directory)


@app.post("/v1/predictions")
async def predictions(
    request: Request,
    image: UploadFile,
    response_format: Literal["json", "zip"] = "json",
    model: Literal[
        "cubicasa",
        "cubicasa-detail",
        "paddleocr",
    ] = "cubicasa",
):
    try:
        data = await image.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Upload exceeds 25 MiB")
        if model != request.app.state.local_model:
            raise HTTPException(422, "Model is not hosted by this worker")
        capacity = request.app.state.inference_capacity
        # No await between checking capacity and acquiring it: excess work
        # returns to the caller's durable queue instead of timing out here.
        if capacity.locked():
            raise HTTPException(
                503, "Model worker busy; retry later", headers={"Retry-After": "5"}
            )
        async with capacity:
            started = time.monotonic()
            request_id = secrets.token_hex(8)
            logger = logging.getLogger("uvicorn.error")
            logger.info("Inference started id=%s model=%s", request_id, model)
            try:
                return await run_in_threadpool(
                    predict, request.app.state.segmentor, data, response_format
                )
            finally:
                logger.info(
                    "Inference finished id=%s model=%s seconds=%.3f",
                    request_id, model, time.monotonic() - started,
                )
    finally:
        await image.close()
