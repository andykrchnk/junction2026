# Drawing inference gateway

`POST /v1/geometry` and `POST /v1/ocr` accept multipart field `image` and require
`X-API-Key`. Each runs only its own worker. Both return the original worker JSON
under `prediction`. Geometry also returns indexed `rooms` and `fixtures` with
decoded GeoJSON, normalized shape IDs and fixture-to-room distances in pixels.
Null entries preserve indices for unusable polygons. The TypeScript server
selects layout objects and applies the proximity threshold.

The gateway starts in `service.py`. `routes.py` handles HTTP and backpressure,
`schemas.py` validates inputs and worker responses, and `predictions.py` handles
image normalization and coordinate checks. `decision_service.py` schedules MLX
work on a single thread. Only `adapters/mlx_adapter.py` imports the MLX SDK.

## Local decisions

`POST /v1/decisions` requires the same `X-API-Key`. Send a JSON object with
a text `state`, a `questions` object keyed by question name, and an `images`
array of up to three PNG, JPEG or WebP data URLs. The gateway uses the installed
checkpoint and returns the model name and answers with their probabilities.
The TypeScript server owns the questions and interprets the answers.

Run `pnpm setup:decisions` on Apple Silicon to enable the optional model.
The gateway executes one decision at a time. Busy requests return 503 with
`Retry-After`. An unavailable model returns 503 without affecting readiness.
Invalid or truncated input returns 422.

## Operations

The gateway requires an ASCII `INFERENCE_API_KEY` of at least 32 characters.
`CUBICASA_DETAIL_URL` and `PADDLEOCR_URL` point to the private workers.
`PIPELINE_CONCURRENCY` limits concurrent requests to 1–32 (default 15).
Geometry and OCR uploads are limited to one image, 25 MiB and 40 million pixels.
Busy workers return HTTP 503 with `Retry-After`.

Use `GET /health/live` for liveness and `GET /health/ready` to check both workers.
Run `python -m unittest test_contract` from this directory with the gateway
dependencies installed. The suite uses synthetic images and mocked worker HTTP
responses. See [inference setup](../README.md) for deployment.
