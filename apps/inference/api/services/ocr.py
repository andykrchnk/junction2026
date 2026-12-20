from adapters.workers import predict_raw
from config import Settings

from services.images import decode


def predict(data: bytes, settings: Settings):
    size, encoded = decode(data)
    worker, raw = predict_raw(settings.ocr_url, settings.api_key, encoded, "paddleocr", size)
    if worker.ocr is None:
        raise ValueError("Missing OCR tokens")
    return {"prediction": raw}
