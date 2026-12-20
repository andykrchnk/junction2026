import logging
from typing import Literal

import httpx
from config import Settings
from schemas.workers import WorkerResponse


class WorkerFailure(Exception):
    def __init__(self, message, status_code=502):
        super().__init__(message)
        self.status_code = status_code


def predict_raw(
    url: str,
    key: str,
    image: bytes,
    model: Literal["cubicasa-detail", "paddleocr"],
    size: tuple[int, int],
) -> tuple[WorkerResponse, dict]:
    try:
        with httpx.Client(timeout=httpx.Timeout(180, connect=10), follow_redirects=False) as client:
            response = client.post(
                url.rstrip("/") + "/v1/predictions",
                params={"model": model, "response_format": "json"},
                headers={"x-api-key": key},
                files={"image": ("drawing.png", image, "image/png")},
            )
            if response.status_code == 503:
                raise WorkerFailure("Model worker busy or unavailable; retry later", 503)
            if response.status_code == 504:
                raise WorkerFailure("Model worker timed out", 504)
            response.raise_for_status()
            raw = response.json()
            result = WorkerResponse.model_validate(raw)
            if result.model.get("name") != model or not result.model.get("version"):
                raise ValueError("Unexpected worker identity")
            if raw.get("coordinate_system") != "original_image_pixels":
                raise ValueError("Unexpected coordinate system")
            if (result.image.width, result.image.height) != size:
                raise WorkerFailure("Processing output failed validation")
            return result, raw
    except httpx.TimeoutException as exc:
        logging.getLogger("uvicorn.error").warning("Worker timed out model=%s", model)
        raise WorkerFailure("Model worker timed out", 504) from exc
    except (httpx.HTTPError, ValueError) as exc:
        logging.getLogger("uvicorn.error").warning(
            "Worker failed model=%s error_type=%s", model, type(exc).__name__
        )
        raise WorkerFailure("Worker unavailable or response invalid") from exc


async def check_workers(settings: Settings):
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            for url in (settings.geometry_url, settings.ocr_url):
                response = await client.get(url + "/health/ready")
                response.raise_for_status()
    except httpx.HTTPError as error:
        raise WorkerFailure("A required model worker is unavailable", 503) from error
