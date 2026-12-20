"""Validate model inputs and collect JSON or archive artifacts."""

import io
import shutil
import tempfile
import warnings
from dataclasses import dataclass
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from PIL import Image, UnidentifiedImageError
from worker_schemas import ResponseFormat


class InvalidImage(ValueError):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class Archive:
    path: Path

    def cleanup(self):
        shutil.rmtree(self.path.parent)


MAX_IMAGE_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS


def validate_image(data: bytes) -> None:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if image.format not in {"PNG", "JPEG", "TIFF", "BMP", "WEBP"}:
                    raise InvalidImage(415, "Unsupported image format")
                if image.width * image.height > MAX_IMAGE_PIXELS:
                    raise InvalidImage(413, "Image exceeds 40 million pixels")
                image.verify()
    except (Image.DecompressionBombWarning, Image.DecompressionBombError) as error:
        raise InvalidImage(413, "Image dimensions too large") from error
    except (UnidentifiedImageError, OSError, SyntaxError) as error:
        raise InvalidImage(422, "Invalid image") from error


def predict(segmentor, data: bytes, response_format: ResponseFormat):
    validate_image(data)
    directory = Path(tempfile.mkdtemp(prefix="cubicasa-"))
    try:
        source = directory / "drawing.png"
        with Image.open(io.BytesIO(data)) as image:
            image.convert("RGB").save(source)
        summary, output = segmentor.run(source, directory / "output", response_format == "zip")
        if response_format == "json":
            return summary
        archive_path = directory / "prediction.zip"
        with ZipFile(archive_path, "w", ZIP_DEFLATED) as archive:
            for artifact in output.iterdir():
                archive.write(artifact, artifact.name)
        directory = None
        return Archive(archive_path)
    finally:
        if directory is not None:
            shutil.rmtree(directory)
