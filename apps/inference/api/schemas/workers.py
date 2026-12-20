from pydantic import BaseModel, ConfigDict

from schemas.common import ImageSize
from schemas.geometry import WorkerRecord
from schemas.ocr import OCRToken


class WorkerResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")
    image: ImageSize
    model: dict[str, str]
    room_instances: list[WorkerRecord] | None = None
    icon_detections: list[WorkerRecord] | None = None
    review_icon_detections: list[WorkerRecord] | None = None
    ocr: list[OCRToken] | None = None
