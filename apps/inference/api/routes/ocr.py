from fastapi import APIRouter, Request, UploadFile
from services import ocr

from routes.upload import run_model

router = APIRouter()


@router.post("/v1/ocr")
async def predict(request: Request, image: UploadFile):
    return await run_model(request, image, ocr.predict)
