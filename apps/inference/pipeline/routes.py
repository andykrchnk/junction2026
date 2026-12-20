from adapters.mlx_adapter import DecisionFailure, InvalidDecision
from clients.workers import WorkerFailure, check_workers
from decision_service import DecisionBusy
from fastapi import APIRouter, HTTPException, Request, UploadFile
from predictions import InvalidImage, ModelName, predict
from pydantic import ValidationError
from schemas import DecisionInput
from starlette.concurrency import run_in_threadpool

MAX_BYTES = 25 * 1024 * 1024
router = APIRouter()


@router.get("/health/live")
def live():
    return {"status": "alive"}


@router.get("/health/ready")
async def ready(request: Request):
    settings = request.app.state.settings
    try:
        await check_workers(settings)
    except WorkerFailure as error:
        raise HTTPException(503, str(error)) from error
    return {"status": "ready"}


@router.post("/v1/decisions")
async def decisions(request: Request):
    decide = request.app.state.decide
    if decide is None:
        raise HTTPException(503, "Local decisions unavailable")
    try:
        body = DecisionInput.model_validate_json(await request.body())
    except ValidationError:
        # Keep drawing data out of validation responses.
        raise HTTPException(422, "Invalid decision request") from None
    try:
        return await decide(body)
    except DecisionBusy as error:
        raise HTTPException(503, "Decision model busy", headers={"Retry-After": "1"}) from error
    except InvalidDecision as error:
        raise HTTPException(422, str(error)) from error
    except DecisionFailure as error:
        raise HTTPException(502, str(error)) from error


@router.post("/v1/geometry")
async def geometry(request: Request, image: UploadFile):
    return await run_model(request, image, "cubicasa-detail")


@router.post("/v1/ocr")
async def ocr(request: Request, image: UploadFile):
    return await run_model(request, image, "paddleocr")


async def run_model(request: Request, image: UploadFile, model: ModelName):
    capacity = request.app.state.capacity
    try:
        if capacity.locked():
            raise HTTPException(503, "Processing busy; retry later", headers={"Retry-After": "1"})
        async with capacity:
            data = await image.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise HTTPException(413, "Upload exceeds 25 MiB")
            try:
                return await run_in_threadpool(predict, data, request.app.state.settings, model)
            except InvalidImage as error:
                raise HTTPException(error.status_code, str(error)) from error
            except WorkerFailure as error:
                raise HTTPException(
                    error.status_code,
                    str(error),
                    headers={"Retry-After": "5"} if error.status_code == 503 else None,
                ) from error
            except (ValueError, KeyError, TypeError):
                raise HTTPException(502, "Processing output failed validation")
    finally:
        await image.close()
