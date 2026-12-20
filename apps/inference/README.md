# Floor-plan processing

The TypeScript server calls `POST /v1/geometry`, `POST /v1/ocr` and the optional
`POST /v1/decisions` through one authenticated gateway. The gateway decodes
model geometry and returns original worker predictions.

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
Stop the processes with Ctrl+C.

On Apple Silicon, startup syncs each dedicated environment to its own
`requirements-macos.lock`. The optional decisions gateway uses Python 3.12.
Other platforms and the GPU images use their own requirements.

To update a lock, edit the runtime's direct requirements and run this from
its directory on Apple Silicon. Use Python 3.12 for decisions. For the standard
gateway, use `requirements.txt` as input. A change to that file also requires
recompiling the decisions lock.

```sh
uv pip compile --python 3.11 --no-header --no-annotate --no-strip-extras requirements-local.txt -o requirements-macos.lock
```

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
Setup installs [MLX Decision](https://github.com/armbues/mlx-decision) in an
isolated Python 3.12 gateway environment. Its Hugging Face downloader fetches the
[official Perplexity checkpoint](https://huggingface.co/perplexity-ai/pplx-decider-flash-v1.2)
one shard at a time and converts it to 4-bit MLX locally. Allow about 9 GB
of downloads and 3 GB for the finished model, plus temporary storage for a shard.
Subsequent runs reuse the converted model.

The local gateway loads MLX Decision as a Python library in offline mode.
`POST /v1/decisions` uses the same port (8002) and `X-API-Key` as geometry
and OCR. If the optional model cannot load, only decisions are unavailable.
See the [gateway contract](pipeline/README.md) for request details.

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
