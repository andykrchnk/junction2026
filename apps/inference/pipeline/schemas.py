"""Validated model worker responses."""

from typing import Annotated
from pydantic import BaseModel, ConfigDict, Field
from taxonomy import RoomClass, IconClass

Score = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Number = Annotated[float, Field(allow_inf_nan=False)]
Position = tuple[Number, Number]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ImageSize(Model):
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class WorkerRecord(BaseModel):
    model_config = ConfigDict(extra="ignore")
    geometry_wkt: str | None = None
    bbox: tuple[Number, Number, Number, Number]
    confidence: Score
    class_: IconClass | None = Field(default=None, alias="class")
    model_label: RoomClass | None = None
    requires_verification: bool = False


class OCRToken(Model):
    polygon: list[Position] = Field(min_length=3)
    text: str = Field(max_length=4096)
    confidence: Score


class WorkerResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")
    image: ImageSize
    model: dict[str, str]
    room_instances: list[WorkerRecord] | None = None
    icon_detections: list[WorkerRecord] | None = None
    review_icon_detections: list[WorkerRecord] | None = None
    ocr: list[OCRToken] | None = None
