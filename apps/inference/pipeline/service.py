"""Single authenticated HTTP entrypoint. Geometry and OCR run in private workers."""

import asyncio
import hmac
import io
import warnings
from contextlib import asynccontextmanager
import httpx
from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from PIL import Image, UnidentifiedImageError
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool
from config import Settings
from clients.decisions import DecisionInput, decision_runtime
from clients.workers import WorkerFailure, predict_raw
from spatial import decode_polygons

MAX_BYTES = 25 * 1024 * 1024
MAX_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


@asynccontextmanager
async def lifespan(app):
    app.state.settings = Settings.load()
    app.state.capacity = asyncio.Semaphore(app.state.settings.concurrency)
    async with decision_runtime(app.state.settings.decision_model_path) as decide:
        app.state.decide = decide
        yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


class Boundary:
    """Authenticate and limit actual body bytes before multipart parsing/spooling."""

    def __init__(self, application):
        self.application = application

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/v1/"):
            return await self.application(scope, receive, send)
        headers = dict(scope["headers"])
        expected = app.state.settings.api_key.encode()
        if not hmac.compare_digest(headers.get(b"x-api-key", b""), expected):
            return await JSONResponse({"detail": "Invalid API key"}, 401)(
                scope, receive, send
            )
        if scope["method"] == "POST":
            data = bytearray()
            while True:
                event = await receive()
                if event["type"] == "http.disconnect":
                    return
                data.extend(event.get("body", b""))
                if len(data) > MAX_BYTES + 1024 * 1024:
                    return await JSONResponse({"detail": "Upload too large"}, 413)(
                        scope, receive, send
                    )
                if not event.get("more_body"):
                    break
            delivered = False

            async def replay():
                nonlocal delivered
                if not delivered:
                    delivered = True
                    return {
                        "type": "http.request",
                        "body": bytes(data),
                        "more_body": False,
                    }
                return await receive()

            return await self.application(scope, replay, send)
        return await self.application(scope, receive, send)


@app.get("/health/live")
def live():
    return {"status": "alive"}


@app.get("/health/ready")
async def ready(request: Request):
    settings = request.app.state.settings
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            for url in [settings.geometry_url, settings.ocr_url]:
                response = await client.get(url + "/health/ready")
                response.raise_for_status()
    except httpx.HTTPError:
        raise HTTPException(503, "A required model worker is unavailable")
    return {"status": "ready"}


def decode(data):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as source:
                if source.format not in {"PNG", "JPEG", "TIFF", "BMP", "WEBP"}:
                    raise HTTPException(415, "Unsupported image format")
                if source.width * source.height > MAX_PIXELS:
                    raise HTTPException(413, "Image exceeds 40 million pixels")
                if getattr(source, "n_frames", 1) != 1:
                    raise HTTPException(422, "Supply a single rendered page")
                source.verify()
            with Image.open(io.BytesIO(data)) as source:
                image = source.convert("RGB")
            encoded = io.BytesIO()
            image.save(encoded, format="PNG")
            return image, encoded.getvalue()
    except (Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise HTTPException(413, "Image dimensions too large")
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
        raise HTTPException(422, "Invalid image")


@app.post("/v1/decisions")
async def decisions(request: Request):
    decide = request.app.state.decide
    if decide is None:
        raise HTTPException(503, "Local decisions unavailable")
    try:
        body = DecisionInput.model_validate_json(await request.body())
    except ValidationError:
        # Keep drawing data out of validation responses.
        raise HTTPException(422, "Invalid decision request") from None
    return await decide(body)


@app.post("/v1/geometry")
async def geometry(request: Request, image: UploadFile):
    return await run_model(request, image, "cubicasa-detail")


@app.post("/v1/ocr")
async def ocr(request: Request, image: UploadFile):
    return await run_model(request, image, "paddleocr")


def model_output(raster, encoded, settings, model):
    url = settings.geometry_url if model == "cubicasa-detail" else settings.ocr_url
    worker, raw = predict_raw(url, settings.api_key, encoded, model)
    if (worker.image.width, worker.image.height) != raster.size:
        raise ValueError("Worker coordinate system mismatch")
    if model == "paddleocr":
        if worker.ocr is None:
            raise ValueError("Missing OCR tokens")
        return {"prediction": raw}
    return {"prediction": raw, **decode_polygons(worker)}


async def run_model(request, image, model):
    capacity = request.app.state.capacity
    try:
        if capacity.locked():
            raise HTTPException(
                503, "Processing busy; retry later", headers={"Retry-After": "1"}
            )
        async with capacity:
            data = await image.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise HTTPException(413, "Upload exceeds 25 MiB")
            raster, encoded = await run_in_threadpool(decode, data)
            try:
                return await run_in_threadpool(
                    model_output, raster, encoded, request.app.state.settings, model
                )
            except WorkerFailure as error:
                raise HTTPException(
                    error.status_code, str(error),
                    headers={"Retry-After": "5"} if error.status_code == 503 else None,
                ) from error
            except (ValueError, KeyError, TypeError):
                raise HTTPException(502, "Processing output failed validation")
    finally:
        await image.close()


application = Boundary(app)
