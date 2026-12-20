from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field


class DecisionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: str
    questions: dict[str, dict] = Field(min_length=1, max_length=32)
    # The SDK also accepts local file paths. HTTP callers may only supply data.
    images: list[Annotated[str, Field(pattern=r"^data:image/(png|jpeg|webp);base64,")]] = Field(
        max_length=3
    )
