"""Private model worker lifecycle and authentication."""

import asyncio
import hmac
import os
from contextlib import asynccontextmanager

from adapters import load_adapter
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from worker_routes import MAX_UPLOAD_BYTES, router


@asynccontextmanager
async def lifespan(app: FastAPI):
    api_key = os.environ.get("INFERENCE_API_KEY", "")
    if len(api_key) < 32 or not api_key.isascii():
        raise RuntimeError("INFERENCE_API_KEY must contain at least 32 ASCII characters")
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
    app.state.adapter = await run_in_threadpool(
        load_adapter, local_model, None if device == "auto" else device
    )
    yield
    del app.state.adapter


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def authenticate(request: Request, call_next):
    if request.url.path == "/v1/predictions":
        supplied_key = request.headers.get("x-api-key", "")
        if not hmac.compare_digest(supplied_key.encode(), request.app.state.api_key.encode()):
            return JSONResponse({"detail": "Invalid API key"}, status_code=401)
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                too_large = int(content_length) > MAX_UPLOAD_BYTES + 1024 * 1024
            except ValueError:
                return JSONResponse({"detail": "Invalid Content-Length"}, status_code=400)
            if too_large:
                return JSONResponse({"detail": "Upload too large"}, status_code=413)
    return await call_next(request)


app.include_router(router)
