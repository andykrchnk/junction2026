from collections.abc import Callable

from adapters.workers import WorkerFailure
from config import MAX_BYTES, Settings
from fastapi import HTTPException, Request, UploadFile
from services.images import InvalidImage
from starlette.concurrency import run_in_threadpool


async def run_model(
    request: Request, image: UploadFile, predict: Callable[[bytes, Settings], dict]
):
    capacity = request.app.state.capacity
    try:
        if capacity.locked():
            raise HTTPException(503, "Processing busy; retry later", headers={"Retry-After": "1"})
        async with capacity:
            data = await image.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise HTTPException(413, "Upload exceeds 25 MiB")
            try:
                return await run_in_threadpool(predict, data, request.app.state.settings)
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
