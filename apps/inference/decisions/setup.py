"""Install the optional, offline Apple Silicon verification model and gateway."""

import json
import platform
import subprocess
from pathlib import Path

APP = Path(__file__).resolve().parent
ROOT = APP.parents[2] / ".local/inference/decisions"
REPOSITORY = "perplexity-ai/pplx-decider-flash-v1.2"
GATEWAY = ROOT / "gateway"
MODEL = ROOT / "official" / Path(REPOSITORY).name


def sync_gateway():
    python = GATEWAY / "bin/python"
    if not python.exists():
        subprocess.run(["uv", "venv", "--python", "3.12", GATEWAY], check=True)
    subprocess.run(
        [
            "uv",
            "pip",
            "sync",
            "--python",
            python,
            APP / "requirements-macos.lock",
        ],
        check=True,
    )


def setup():
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Local decisions require Apple Silicon.")
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    sync_gateway()
    if not MODEL.exists():
        subprocess.run(
            [
                GATEWAY / "bin/mlx-decision",
                "download",
                REPOSITORY,
                "--local-dir",
                MODEL,
                "--bits",
                "4",
                "--yes",
            ],
            check=True,
        )
    metadata = json.loads((MODEL / "mlx_decision.json").read_text())
    if (
        metadata["source"] != REPOSITORY
        or not metadata["vision"]
        or metadata["quantization"]["bits"] != 4
    ):
        raise SystemExit(f"Unexpected MLX checkpoint. Move {MODEL} aside and rerun setup.")


if __name__ == "__main__":
    setup()
