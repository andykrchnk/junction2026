"""Run the standard processing API and its two model workers on loopback."""

import os
import secrets
import signal
import subprocess
import sys
import time

from decisions.setup import GATEWAY, MODEL, sync_gateway
from setup_local import APP, LOCAL, python, setup


def serve():
    def stop(signum, frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    # Recheck dependencies and model digests even after an interrupted setup.
    setup()
    decisions = (GATEWAY / "bin/python").is_file() and MODEL.is_dir()
    if decisions:
        try:
            sync_gateway()
        except subprocess.CalledProcessError:
            print("MLX environment sync failed. Starting without local decisions.", file=sys.stderr)
            decisions = False
    key_file = LOCAL / "local.env"
    if not key_file.exists():
        with open(key_file, "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as file:
            file.write(f"INFERENCE_API_KEY={secrets.token_hex(32)}\n")
            file.write("INFERENCE_BASE_URL=http://127.0.0.1:8002\n")
    config = dict(line.split("=", 1) for line in key_file.read_text().splitlines())
    device = os.environ.get(
        "INFERENCE_DEVICE",
        "mps" if sys.platform == "darwin" and os.uname().machine == "arm64" else "cpu",
    )
    children = []

    def start(name, port, interpreter=None, **settings):
        worker = name != "pipeline"
        children.append(
            subprocess.Popen(
                [
                    interpreter or python(name),
                    "-m",
                    "uvicorn",
                    "service:app" if worker else "service:application",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                ],
                cwd=APP / ("cubicasa" if worker else "pipeline"),
                env={
                    **os.environ,
                    "INFERENCE_API_KEY": config["INFERENCE_API_KEY"],
                    **settings,
                },
            )
        )

    try:
        start(
            "cubicasa",
            8003,
            INFERENCE_CONCURRENCY="1",
            INFERENCE_LOCAL_MODEL="cubicasa-detail",
            INFERENCE_DEVICE=device,
        )
        start(
            "ocr",
            8004,
            INFERENCE_CONCURRENCY="1",
            INFERENCE_LOCAL_MODEL="paddleocr",
            INFERENCE_DEVICE="cpu",
            FLAGS_enable_pir_api="0",
            OMP_NUM_THREADS="1",
            PADDLEOCR_WEIGHTS=str(LOCAL / "models"),
        )
        start(
            "pipeline",
            8002,
            interpreter=GATEWAY / "bin/python" if decisions else None,
            DECISION_MODEL_PATH=str(MODEL) if decisions else "",
            HF_HUB_OFFLINE="1",
            CUBICASA_DETAIL_URL="http://127.0.0.1:8003",
            PADDLEOCR_URL="http://127.0.0.1:8004",
            PIPELINE_CONCURRENCY="1",
        )
        while all(child.poll() is None for child in children):
            time.sleep(0.5)
        raise SystemExit("Inference process exited unexpectedly")
    finally:
        # Process groups and package runners can both forward the same shutdown signal.
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        for child in children:
            if child.poll() is None:
                child.terminate()
        for child in children:
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


if __name__ == "__main__":
    serve()
