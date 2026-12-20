from adapters.workers import WorkerFailure, check_workers
from fastapi import APIRouter, HTTPException, Request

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
