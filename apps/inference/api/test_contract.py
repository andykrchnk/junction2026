"""Authenticated gateway contracts with only worker HTTP calls mocked."""

import io
import os
import unittest
from contextlib import ExitStack
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from PIL import Image
from service import application


class Contract(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        key = "x" * 32
        stack.enter_context(patch.dict(os.environ, {"INFERENCE_API_KEY": key}, clear=True))
        self.client = stack.enter_context(TestClient(application, headers={"X-API-Key": key}))
        self.post = stack.enter_context(
            patch("clients.workers.httpx.Client")
        ).return_value.__enter__.return_value.post
        png = io.BytesIO()
        Image.new("RGB", (100, 100)).save(png, "PNG")
        self.files = {"image": ("plan.png", png.getvalue(), "image/png")}

    def predict(self, stage, **fields):
        model = "cubicasa-detail" if stage == "geometry" else "paddleocr"
        prediction = {
            "image": {"width": 100, "height": 100},
            "model": {"name": model, "version": "v1"},
            "coordinate_system": "original_image_pixels",
            **fields,
        }
        self.post.return_value = httpx.Response(
            200, json=prediction, request=httpx.Request("POST", "http://worker/")
        )
        return self.client.post("/v1/" + stage, files=self.files)

    def test_authentication_precedes_upload(self):
        for stage in ("geometry", "ocr"):
            response = self.client.post("/v1/" + stage, headers={"X-API-Key": "wrong"})
            self.assertEqual(response.status_code, 401)
        self.post.assert_not_called()

    def test_only_model_routes_are_exposed(self):
        for path in ("/v1/process", "/v1/predictions"):
            self.assertEqual(self.client.post(path, files=self.files).status_code, 404)
        self.assertEqual(self.client.get("/v1/schema").status_code, 404)
        self.post.assert_not_called()

    def test_geometry_preserves_raw_rows_holes_and_review_candidates(self):
        room = {
            "model_label": "Bedroom",
            "confidence": 0.7,
            "bbox": [0, 0, 20, 20],
            "geometry_wkt": "POLYGON ((0 0,20 0,20 20,0 20,0 0),(5 5,5 8,8 8,8 5,5 5))",
            "class_scores": {"Bedroom": 0.7},
        }
        door = {
            "class": "Door",
            "confidence": 0.6,
            "bbox": [22, 5, 24, 10],
            "requires_verification": True,
        }
        response = self.predict(
            "geometry",
            room_instances=[room, room],
            icon_detections=[],
            review_icon_detections=[door],
        )
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result["prediction"]["room_instances"], [room, room])
        self.assertEqual(result["prediction"]["review_icon_detections"], [door])
        self.assertEqual(len(result["rooms"][0]["geometry"]["coordinates"]), 2)
        self.assertEqual(result["rooms"][0]["shape_id"], result["rooms"][1]["shape_id"])
        self.assertEqual(result["fixtures"][0]["room_distances"], [2, 2])
        self.post.assert_called_once()
        self.assertEqual(self.post.call_args.args[0], "http://cubicasa-detail:8001/v1/predictions")

    def test_invalid_geometry_keeps_source_indices(self):
        row = {"class": "Sink", "confidence": 0.7, "bbox": [-1, 0, 4, 4]}
        result = self.predict(
            "geometry",
            room_instances=[],
            icon_detections=[row, dict(row, bbox=[1, 1, 2, 2])],
            review_icon_detections=[],
        ).json()
        self.assertIsNone(result["fixtures"][0])
        self.assertEqual(result["fixtures"][1]["geometry"]["type"], "Polygon")

    def test_ocr_preserves_tokens_without_calling_geometry(self):
        token = {"text": "12.5 m²", "confidence": 0.8, "polygon": [[1, 1], [1, 2], [2, 2], [2, 1]]}
        response = self.predict("ocr", ocr=[token])
        self.assertEqual(response.json()["prediction"]["ocr"], [token])
        self.post.assert_called_once()
        self.assertEqual(self.post.call_args.args[0], "http://paddleocr:8001/v1/predictions")

    def test_empty_and_missing_predictions_are_distinct(self):
        self.assertEqual(self.predict("ocr", ocr=[]).status_code, 200)
        self.assertEqual(self.predict("ocr").status_code, 502)
        self.assertEqual(self.predict("geometry").status_code, 502)

    def test_wrong_model_coordinates_and_classes_are_rejected(self):
        for fields in (
            {"model": {"name": "unknown", "version": "v1"}},
            {"coordinate_system": "scaled"},
            {"image": {"width": 10, "height": 20}},
        ):
            self.assertEqual(self.predict("ocr", ocr=[], **fields).status_code, 502)
        row = {"class": "Invented", "bbox": [0, 0, 2, 2], "confidence": 0.7}
        response = self.predict(
            "geometry", room_instances=[], icon_detections=[row], review_icon_detections=[]
        )
        self.assertEqual(response.status_code, 502)

    def test_busy_worker_reports_backpressure(self):
        self.post.return_value = httpx.Response(503)
        response = self.client.post("/v1/ocr", files=self.files)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers["Retry-After"], "5")
