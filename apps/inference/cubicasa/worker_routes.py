import logging
import secrets
import time

from fastapi import APIRouter, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from prediction import Archive, InvalidImage, predict
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from worker_schemas import ModelName, ResponseFormat

MAX_UPLOAD_BYTES = 25 * 1024 * 1024
router = APIRouter()


@router.get("/health/live")
def live():
    return {"status": "alive"}


@router.get("/health/ready")
def ready(request: Request):
    return {
        "status": "ready",
        "device": request.app.state.adapter.device,
        "local_model": request.app.state.local_model,
    }


@router.post("/v1/predictions")
async def predictions(
    request: Request,
    image: UploadFile,
    response_format: ResponseFormat = "json",
    model: ModelName = "cubicasa",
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
            raise HTTPException(503, "Model worker busy; retry later", headers={"Retry-After": "5"})
        async with capacity:
            started = time.monotonic()
            request_id = secrets.token_hex(8)
            logger = logging.getLogger("uvicorn.error")
            logger.info("Inference started id=%s model=%s", request_id, model)
            try:
                result = await run_in_threadpool(
                    predict, request.app.state.adapter, data, response_format
                )
                if isinstance(result, Archive):
                    return FileResponse(
                        result.path,
                        media_type="application/zip",
                        filename="prediction.zip",
                        background=BackgroundTask(result.cleanup),
                    )
                return JSONResponse(result)
            except InvalidImage as error:
                raise HTTPException(error.status_code, str(error)) from error
            finally:
                logger.info(
                    "Inference finished id=%s model=%s seconds=%.3f",
                    request_id,
                    model,
                    time.monotonic() - started,
                )
    finally:
        await image.close()
