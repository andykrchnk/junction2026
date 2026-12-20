"""Install the optional, offline Apple Silicon verification worker."""

import hashlib
import json
import os
import platform
import secrets
import struct
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

APP = Path(__file__).resolve().parent
ROOT = APP.parents[2] / ".local/inference/decisions"
MODEL = ROOT / "pplx-decider-flash-v1.2"
TEXT = "https://huggingface.co/Jakevin/pplx-decider-flash-v1.2-mlx/resolve/ddabdbe27d161fb9175b8e5e3fb88ac706f70bac/"
SOURCE = "https://huggingface.co/perplexity-ai/pplx-decider-flash-v1.2/resolve/281b36bf3a1107754a1c9ad5ae30851ac83579c3/"


def download(url, path, byte_range=None):
    command = ["curl", "-fsSL", "--retry", "4", "--output", str(path)]
    if byte_range:
        command.extend(["--range", byte_range])
    subprocess.run([*command, url], check=True)


def extract_vision(path):
    # The quantized checkpoint omits the vision encoder. Rebase the official
    # shard's contiguous visual tensors into a standalone safetensors file.
    url = SOURCE + "model-00002-of-00002.safetensors"
    header = path.with_suffix(".header")
    download(url, header, "0-57055")
    data = header.read_bytes()
    size = struct.unpack("<Q", data[:8])[0]
    if size != len(data) - 8:
        raise ValueError("Unexpected vision shard header")
    tensors = {k: v for k, v in json.loads(data[8:]).items() if "visual" in k}
    start = min(t["data_offsets"][0] for t in tensors.values())
    end = max(t["data_offsets"][1] for t in tensors.values())
    for tensor in tensors.values():
        tensor["data_offsets"] = [offset - start for offset in tensor["data_offsets"]]
    chunk = path.with_suffix(".part")
    raw = json.dumps(tensors).encode()
    raw += b" " * (-len(raw) % 8)
    with path.open("wb") as file:
        file.write(struct.pack("<Q", len(raw)) + raw)
        for offset in range(start, end, 32 * 1024**2):
            last = min(offset + 32 * 1024**2, end) - 1
            download(url, chunk, f"{len(data) + offset}-{len(data) + last}")
            file.write(chunk.read_bytes())


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def setup():
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Local decisions require Apple Silicon.")
    MODEL.mkdir(parents=True, exist_ok=True)
    python = ROOT / "venv/bin/python"
    if not python.exists():
        subprocess.run(["uv", "venv", "--python", "3.13", ROOT / "venv"], check=True)
    subprocess.run([
        "uv", "pip", "install", "--python", python,
        "mlx-decision==1.4.0", "tokenizers==0.22.2",
    ], check=True)
    with TemporaryDirectory(dir=ROOT) as directory:
        for line in (APP / "checksums.sha256").read_text().splitlines():
            expected, name = line.split()
            target = MODEL / name
            if target.is_file() and digest(target) == expected:
                continue
            path = Path(directory) / name
            if name == "model-vision.safetensors":
                extract_vision(path)
            else:
                download((SOURCE if name == "processor_config.json" else TEXT) + name, path)
            if digest(path) != expected:
                raise ValueError(f"Checksum mismatch for {name}")
            path.replace(target)
    key = ROOT / "key"
    if not key.exists():
        with key.open("x", opener=lambda path, flags: os.open(path, flags, 0o600)) as file:
            file.write(secrets.token_hex(32))


if __name__ == "__main__":
    setup()
