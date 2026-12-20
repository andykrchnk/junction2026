"""Keep loading and inference on one Metal thread for the lifetime of the gateway."""

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path

from adapters.mlx import load_model, predict
from schemas.decisions import DecisionInput

logger = logging.getLogger("uvicorn.error")


class DecisionBusy(Exception):
    pass


@asynccontextmanager
async def decision_runtime(path: str):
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

        async def decide(body: DecisionInput):
            nonlocal active
            if active is not None and not active.done():
                raise DecisionBusy
            active = loop.run_in_executor(executor, predict, model, body)
            # A disconnected caller does not stop a running Metal operation.
            return await asyncio.shield(active)

        yield decide
