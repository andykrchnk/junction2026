"""Validated model worker responses."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, field_validator
from taxonomy import ICON_CLASSES, ROOM_CLASSES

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
    class_: str | None = Field(default=None, alias="class")
    model_label: str | None = None
    requires_verification: bool = False

    @field_validator("class_")
    @classmethod
    def validate_icon(cls, value: str | None):
        if value is not None and value not in ICON_CLASSES:
            raise ValueError("Unknown icon class")
        return value

    @field_validator("model_label")
    @classmethod
    def validate_room(cls, value: str | None):
        if value is not None and value not in ROOM_CLASSES:
            raise ValueError("Unknown room class")
        return value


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


class DecisionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: str
    questions: dict[str, dict] = Field(min_length=1, max_length=32)
    # The SDK also accepts local file paths. HTTP callers may only supply data.
    images: list[Annotated[str, Field(pattern=r"^data:image/(png|jpeg|webp);base64,")]] = Field(
        max_length=3
    )
