import io
import warnings

from PIL import Image, UnidentifiedImageError


class InvalidImage(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code


MAX_PIXELS = 40_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS


def decode(data: bytes) -> tuple[tuple[int, int], bytes]:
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
