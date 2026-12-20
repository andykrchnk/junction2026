from pydantic import Field

from schemas.common import Model, Position, Score


class OCRToken(Model):
    polygon: list[Position] = Field(min_length=3)
    text: str = Field(max_length=4096)
    confidence: Score
