# Floor-plan processing

The TypeScript server calls the authenticated `POST /v1/geometry` and
`POST /v1/ocr` endpoints separately. The gateway decodes model geometry and
returns original worker predictions.

## Local inference on Apple Silicon

Install pnpm and uv. From the repository root, run:

```sh
pnpm setup:inference
pnpm dev:inference
```

Setup installs separate Python 3.11 environments, downloads missing model files
and verifies their SHA-256 digests. The CubiCasa checkpoint stays in
`apps/inference/cubicasa/weights`. The environments, OCR weights and generated key
stay under the ignored `.local/inference`.
Run setup again after dependency changes. Stop the processes with Ctrl+C.

The API listens on loopback port 8002. CubiCasa Detail uses MPS on Apple Silicon
(port 8003). Use `INFERENCE_DEVICE=cpu pnpm dev:inference` to force CPU geometry.
PaddleOCR runs on CPU (port 8004). Readiness requires both models to load.
In another terminal, check readiness and submit a PNG or JPEG:

```sh
curl -fsS http://127.0.0.1:8002/health/ready
(
    . .local/inference/local.env
    for stage in geometry ocr; do
        curl -fsS "$INFERENCE_BASE_URL/v1/$stage" -H "X-API-Key: $INFERENCE_API_KEY" -F image=@drawing.png
    done
)
```

For the [full local stack](../../README.md#local-development), stop any standalone
inference process and run `pnpm dev` at the repository root. The launcher starts
inference and passes its local credentials to the API automatically.

The standalone inference command requires no cloud credentials. The backend stores the separate geometry and OCR results in GridFS. It still uses
OpenAI for subsequent analysis and chat when configured.

## Optional local room verification

On Apple Silicon, run `pnpm setup:decisions` once and restart `pnpm dev`.
Setup installs MLX Decision in an isolated Python 3.13 environment and checks
the model files against pinned SHA-256 digests. Allow roughly 4 GB of free
space plus temporary download space. The 4-bit text checkpoint comes from
[Jakevin](https://huggingface.co/Jakevin/pplx-decider-flash-v1.2-mlx).
The vision encoder comes from the original
[Perplexity release](https://huggingface.co/perplexity-ai/pplx-decider-flash-v1.2).
Setup extracts the encoder from the published shard without downloading the
full text model again.

The development launcher starts MLX Decision on loopback port 8005 in offline
mode when the setup key is present. The worker uses one model and requires a
bearer token on its inference endpoints. Check `http://127.0.0.1:8005/health`
for the loaded model. The geometry and OCR workers run independently.

## GPU deployment

The standalone Compose project is named `junction-processing`. Existing servers
using `junction-model-comparison` should migrate through the Ansible deployment
first; it stops the old core before claiming the same ports and GPU resources.
Do not start both projects concurrently.

From the repository root (fresh or already migrated server):

```bash
docker compose --project-directory "$PWD" -f apps/inference/compose.yaml build cubicasa-detail paddleocr pipeline
docker compose --project-directory "$PWD" -f apps/inference/compose.yaml up -d
```

The gateway binds to loopback port 8002. CubiCasa Detail and PaddleOCR are
private workers. The deployment mounts model weights and reads the API key
from the private service environment file.

Production no longer depends on experiment Compose files or alternative model
libraries. Historical experiment source is archived under `experiments/floorplans`;
its archive note identifies the Git revision for reproducing the original stack.
Private datasets, weights, checkpoints, reports and benchmark outputs are retained.

See [pipeline behavior and contract](pipeline/README.md) and
[release deployment](../../deploy/processing/README.md).
