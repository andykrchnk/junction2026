"""Install the optional, offline Apple Silicon verification worker."""

import json
import os
import platform
import secrets
import subprocess
from pathlib import Path

APP = Path(__file__).resolve().parent
ROOT = APP.parents[2] / ".local/inference/decisions"
REPOSITORY = "perplexity-ai/pplx-decider-flash-v1.2"
MODEL = ROOT / "official" / Path(REPOSITORY).name


def setup():
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Local decisions require Apple Silicon.")
    MODEL.parent.mkdir(parents=True, exist_ok=True)
    python = ROOT / "venv/bin/python"
    if not python.exists():
        subprocess.run(["uv", "venv", "--python", "3.13", ROOT / "venv"], check=True)
    subprocess.run([
        "uv", "pip", "install", "--python", python,
        "mlx-decision==1.4.0", "tokenizers==0.22.2",
    ], check=True)
    if not MODEL.exists():
        subprocess.run(
            [
                ROOT / "venv/bin/mlx-decision", "download", REPOSITORY,
                "--local-dir", MODEL, "--bits", "4", "--yes",
            ],
            check=True,
        )
    metadata = json.loads((MODEL / "mlx_decision.json").read_text())
    if metadata["source"] != REPOSITORY or not metadata["vision"] or metadata["quantization"]["bits"] != 4:
        raise SystemExit(f"Unexpected MLX checkpoint. Move {MODEL} aside and rerun setup.")
    key = ROOT / "key"
    if not key.exists():
        with key.open("x", opener=lambda path, flags: os.open(path, flags, 0o600)) as file:
            file.write(secrets.token_hex(32))


if __name__ == "__main__":
    setup()
