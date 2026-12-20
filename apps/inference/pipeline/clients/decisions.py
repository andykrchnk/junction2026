"""Optional Apple Silicon inference. All MLX work runs on one thread."""

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger("uvicorn.error")


class DecisionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: str
    questions: dict[str, dict] = Field(min_length=1, max_length=32)
    # The SDK also accepts local file paths. HTTP callers may only supply data.
    images: list[Annotated[str, Field(pattern=r"^data:image/(png|jpeg|webp);base64,")]] = Field(max_length=3)


def load_model(path):
    import mlx_decision

    if not path.is_dir():
        raise FileNotFoundError("Missing local checkpoint")
    return mlx_decision.load(path, max_image_pixels=512 * 512)


def predict(model, body):
    from mlx_decision import DecisionError

    try:
        result = model.decide(body.state, body.questions, images=body.images)
    except DecisionError as error:
        raise HTTPException(422, "Invalid decision input") from error
    except Exception as error:
        logger.error("Decision failed: %s", type(error).__name__)
        raise HTTPException(502, "Decision inference failed") from error
    if result.truncated:
        raise HTTPException(422, "Decision input was truncated")
    return result.to_wire()


@asynccontextmanager
async def decision_runtime(path):
    if not path:
        yield None
        return

    loop = asyncio.get_running_loop()
    with ThreadPoolExecutor(max_workers=1) as executor:
        try:
            model = await loop.run_in_executor(executor, load_model, Path(path))
        except Exception as error:
            logger.warning("Local decisions unavailable: %s", type(error).__name__)
            yield None
            return

        active = None

        async def decide(body):
            nonlocal active
            if active is not None and not active.done():
                raise HTTPException(503, "Decision model busy", headers={"Retry-After": "1"})
            active = loop.run_in_executor(executor, predict, model, body)
            # A disconnected caller does not stop a running Metal operation.
            return await asyncio.shield(active)

        yield decide
