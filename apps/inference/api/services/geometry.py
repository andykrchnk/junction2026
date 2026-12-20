from adapters.workers import predict_raw
from config import Settings

from services.images import decode
from services.spatial import decode_polygons


def predict(data: bytes, settings: Settings):
    size, encoded = decode(data)
    worker, raw = predict_raw(
        settings.geometry_url, settings.api_key, encoded, "cubicasa-detail", size
    )
    return {"prediction": raw, **decode_polygons(worker)}
