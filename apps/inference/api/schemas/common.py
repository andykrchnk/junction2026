"""Validated model worker responses."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

Score = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Number = Annotated[float, Field(allow_inf_nan=False)]
Position = tuple[Number, Number]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ImageSize(Model):
    width: int = Field(gt=0)
    height: int = Field(gt=0)
