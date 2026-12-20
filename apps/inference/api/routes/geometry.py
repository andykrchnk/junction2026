from fastapi import APIRouter, Request, UploadFile
from services import geometry

from routes.upload import run_model

router = APIRouter()


@router.post("/v1/geometry")
async def predict(request: Request, image: UploadFile):
    return await run_model(request, image, geometry.predict)
