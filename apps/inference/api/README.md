# Drawing inference API

`POST /v1/geometry` and `POST /v1/ocr` accept multipart field `image` and require
`X-API-Key`. Each runs only its own worker. Both return the original worker JSON
under `prediction`. Geometry also returns indexed `rooms` and `fixtures` with
decoded GeoJSON, normalized shape IDs and fixture-to-room distances in pixels.
Null entries preserve indices for unusable polygons. The TypeScript server
selects layout objects and applies the proximity threshold.

`main.py` loads settings, starts the decision runtime and registers the routes.
Authentication and body limits run before upload parsing. The routes validate
requests and map errors to HTTP responses. The services handle geometry, OCR
and decisions using the Pydantic contracts in `schemas/`. CubiCasa and PaddleOCR
share the HTTP adapter in `adapters/workers.py`. Only `adapters/mlx.py` imports
the MLX Decision SDK.

## Local decisions

Authenticated `GET /v1/decisions` returns `{"ready": true}` when the optional
model loaded. Readiness does not reserve capacity.

`POST /v1/decisions` requires the same `X-API-Key`. Send a JSON object with
a text `state`, a `questions` object keyed by question name, and an `images`
array of up to three PNG, JPEG or WebP data URLs. The API uses the installed
checkpoint and returns the model name and answers with their probabilities.
The TypeScript server owns the questions and interprets the answers.

Run `pnpm setup:decisions` on Apple Silicon to enable the optional model.
The API executes one decision at a time. Busy requests return 503 with
`Retry-After`. An unavailable model returns 503 without affecting readiness.
Invalid or truncated input returns 422.

## Operations

The API requires an ASCII `INFERENCE_API_KEY` of at least 32 characters.
[config.py](config.py) uses Compose service names by default. The native launcher
selects the loopback worker ports from [local.json](../../../packages/config/local.json).
`PIPELINE_CONCURRENCY` limits concurrent requests to 1–32 (default 15).
Geometry and OCR uploads are limited to one image, 25 MiB and 40 million pixels.
Busy workers return HTTP 503 with `Retry-After`.

Use `GET /health/live` for liveness and `GET /health/ready` to check both workers.
Run `python -m unittest test_contract` from this directory with the API
dependencies installed. The suite uses synthetic images and mocked worker HTTP
responses. See [inference setup](../README.md) for deployment.
