import json
import os
from pathlib import Path

from adapters import empty_summary, metadata, save_summary
from PIL import Image


class PaddleOCRAdapter:
    def __init__(self, device):
        # Import Cython geometry before Paddle loads its bundled native libraries.
        import pyclipper  # noqa: F401
        from paddleocr import PaddleOCR

        self.device = device or "cuda"
        weights = Path(os.environ.get("PADDLEOCR_WEIGHTS", "/weights/ocr"))
        self.ocr = PaddleOCR(
            use_angle_cls=True,
            lang="en",
            use_gpu=self.device == "cuda",
            show_log=False,
            det_model_dir=str(weights / "det"),
            rec_model_dir=str(weights / "rec"),
            cls_model_dir=str(weights / "cls"),
        )

    def run(self, source, output, export_probabilities):
        with Image.open(source) as image:
            summary = empty_summary(image.width, image.height)
        raw = self.ocr.ocr(str(source), cls=True)
        summary.update(
            metadata(
                "paddleocr",
                "2.9.1/PP-OCRv4-en",
                {
                    "rooms": False,
                    "icons": False,
                    "junctions": False,
                    "probabilities": False,
                    "ocr": True,
                },
            )
        )
        summary["ocr"] = [
            {"polygon": box, "text": text, "confidence": float(score)}
            for page in raw
            if page
            for box, (text, score) in page
        ]
        summary["device"] = self.device
        summary["dimension_interpretation"] = "Text only; no inferred physical lengths or units."
        output.mkdir(parents=True, exist_ok=True)
        (output / "raw.json").write_text(json.dumps(raw, ensure_ascii=False))
        return save_summary(summary, output)
