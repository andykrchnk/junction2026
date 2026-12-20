# Floor-plan processing

The production pipeline is CubiCasa geometry and bounded wall-aligned cleanup,
PaddleOCR text extraction, and Decisions verification. Consumers use
`POST /v1/process`; its response contains only the agreed drawing objects.

## Local inference on Apple Silicon

Install pnpm and uv. From the repository root, run:

```sh
pnpm setup:inference
pnpm dev:inference
```

Setup installs separate Python 3.11 environments, downloads missing model files
and verifies their SHA-256 digests. The CubiCasa checkpoint stays in
`apps/inference/cubicasa/weights`. The environments, OCR weights, generated key
and per-request drawing artifacts stay under the ignored `.local/inference`.
Run setup again after dependency changes. Stop the processes with Ctrl+C.

The API listens on loopback port 8002. CubiCasa Detail uses MPS on Apple Silicon
(port 8003). Use `INFERENCE_DEVICE=cpu pnpm dev:inference` to force CPU geometry.
PaddleOCR runs on CPU (port 8004). Readiness requires both models to load.
In another terminal, check readiness and submit a PNG or JPEG:

```sh
curl -fsS http://127.0.0.1:8002/health/ready
(
    . .local/inference/local.env
    curl -fsS "$INFERENCE_BASE_URL/v1/process" -H "X-API-Key: $INFERENCE_API_KEY" -F image=@drawing.png
)
```

For the [full local stack](../../README.md#local-development), stop any standalone
inference process and run `pnpm dev` at the repository root. The launcher starts
inference and passes its local credentials to the API automatically.

The standalone inference
command requires no Atlas or cloud AI credentials. It skips Gemini verification,
returns baseline geometry with `X-Processing-Degraded: gemini` (possibly alongside
other flags), and saves OCR tokens in the private request artifacts. Names and
measurements may be missing. The legacy gateway is disabled locally. The dashboard
backend still uses OpenAI for subsequent analysis and chat when configured.

## GPU deployment

The standalone Compose project is named `junction-processing`. Existing servers
using `junction-model-comparison` should migrate through the Ansible deployment
first; it stops the old core before claiming the same ports and GPU resources.
Do not start both projects concurrently.

From the repository root (fresh or already migrated server):

```bash
docker compose --project-directory "$PWD" -f apps/inference/compose.yaml build inference paddleocr pipeline
docker compose --project-directory "$PWD" -f apps/inference/compose.yaml up -d
```

Persistent inputs are the existing CubiCasa weights directory,
`.local/gpu-comparison/ocr`, the private service environment file, and the Gemini
secret file. No checkpoints or credentials are copied into images. All published
ports bind to loopback. Container code is packaged into images, not bind-mounted.

The four services are the public pipeline on port 8002, the private geometry and
OCR workers, and the compatibility gateway on port 8001. The latter preserves
CubiCasa `/v1/predictions` authentication, upload handling and JSON/ZIP behavior.
Its supported selections are CubiCasa, detailed CubiCasa and OCR. Retired model
names are rejected. Remove this gateway only after legacy consumers migrate.

Production no longer depends on experiment Compose files or alternative model
libraries. Historical experiment source is archived under `experiments/floorplans`;
its archive note identifies the Git revision for reproducing the original stack.
Private datasets, weights, checkpoints, reports and benchmark outputs are retained.

See [pipeline behavior and contract](pipeline/README.md) and
[release deployment](../../deploy/processing/README.md).
