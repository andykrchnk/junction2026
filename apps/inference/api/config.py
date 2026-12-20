import json
import os
from dataclasses import dataclass
from pathlib import Path

MAX_BYTES = 25 * 1024 * 1024


@dataclass(frozen=True)
class LocalPorts:
    host: str
    inference: int
    geometry: int
    ocr: int

    @classmethod
    def load(cls):
        path = Path(__file__).resolve().parents[3] / "packages/config/local.json"
        data = json.loads(path.read_text())
        ports = [data[name] for name in ("inference", "geometry", "ocr")]
        if data["host"] != "127.0.0.1" or not all(
            type(port) is int and 0 < port < 65536 for port in ports
        ):
            raise ValueError("Invalid local inference host or ports")
        return cls(data["host"], *ports)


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
        if os.environ.get("INFERENCE_RUNTIME") == "local":
            local = LocalPorts.load()
            geometry_url = f"http://{local.host}:{local.geometry}"
            ocr_url = f"http://{local.host}:{local.ocr}"
        else:
            geometry_url = "http://cubicasa-detail:8001"
            ocr_url = "http://paddleocr:8001"
        return cls(
            key,
            geometry_url,
            ocr_url,
            concurrency,
            os.environ.get("DECISION_MODEL_PATH", ""),
        )
