from pydantic import BaseModel, ConfigDict, Field, field_validator
from taxonomy import ICON_CLASSES, ROOM_CLASSES

from schemas.common import Number, Score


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
