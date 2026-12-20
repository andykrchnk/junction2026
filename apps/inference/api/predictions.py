"""Normalize a single page and validate predictions in the original coordinate space."""

import io
import warnings
from typing import Literal

from clients.workers import predict_raw
from config import Settings
from PIL import Image, UnidentifiedImageError
from spatial import decode_polygons

ModelName = Literal["cubicasa-detail", "paddleocr"]


class InvalidImage(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code


MAX_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


def decode(data):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as source:
                if source.format not in {"PNG", "JPEG", "TIFF", "BMP", "WEBP"}:
                    raise InvalidImage(415, "Unsupported image format")
                if source.width * source.height > MAX_PIXELS:
                    raise InvalidImage(413, "Image exceeds 40 million pixels")
                if getattr(source, "n_frames", 1) != 1:
                    raise InvalidImage(422, "Supply a single rendered page")
                source.verify()
            with Image.open(io.BytesIO(data)) as source:
                image = source.convert("RGB")
            encoded = io.BytesIO()
            image.save(encoded, format="PNG")
            return image.size, encoded.getvalue()
    except (Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise InvalidImage(413, "Image dimensions too large")
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
        raise InvalidImage(422, "Invalid image")


def predict(data: bytes, settings: Settings, model: ModelName):
    size, encoded = decode(data)
    url = settings.geometry_url if model == "cubicasa-detail" else settings.ocr_url
    worker, raw = predict_raw(url, settings.api_key, encoded, model)
    if (worker.image.width, worker.image.height) != size:
        raise ValueError("Worker coordinate system mismatch")
    if model == "paddleocr":
        if worker.ocr is None:
            raise ValueError("Missing OCR tokens")
        return {"prediction": raw}
    return {"prediction": raw, **decode_polygons(worker)}
