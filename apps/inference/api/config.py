import os
from dataclasses import dataclass

MAX_BYTES = 25 * 1024 * 1024


@dataclass(frozen=True)
class Settings:
    api_key: str
    geometry_url: str
    ocr_url: str
    concurrency: int
    decision_model_path: str

    @classmethod
    def load(cls):
        key = os.environ.get("INFERENCE_API_KEY", "")
        if not key.isascii() or len(key) < 32:
            raise RuntimeError("INFERENCE_API_KEY must be at least 32 ASCII characters")
        try:
            concurrency = int(os.environ.get("PIPELINE_CONCURRENCY", "15"))
        except ValueError:
            raise RuntimeError("PIPELINE_CONCURRENCY must be an integer from 1 to 32") from None
        if not 1 <= concurrency <= 32:
            raise RuntimeError("PIPELINE_CONCURRENCY must be an integer from 1 to 32")
        return cls(
            key,
            os.environ.get("CUBICASA_DETAIL_URL", "http://cubicasa-detail:8001"),
            os.environ.get("PADDLEOCR_URL", "http://paddleocr:8001"),
            concurrency,
            os.environ.get("DECISION_MODEL_PATH", ""),
        )
