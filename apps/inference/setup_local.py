"""Install isolated model runtimes and verify local checkpoints before loading them."""

import hashlib
import platform
import shutil
import subprocess
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory

APP = Path(__file__).resolve().parent
LOCAL = APP.parents[1] / ".local/inference"


def python(name):
    return LOCAL / name / "bin/python"


OCR = {
    "det": (
        "PP-OCRv3/english/en_PP-OCRv3_det_infer.tar",
        "e740eb522521827cc83da3ba33e1c70ccfd9b3cf7d9a24a420ce4ca5ebb8794f",
    ),
    "rec": (
        "PP-OCRv4/english/en_PP-OCRv4_rec_infer.tar",
        "d5ae153a6fbdacd5776543d3194c4258154ed6f83467d55de1cc345f7dd20322",
    ),
    "cls": (
        "dygraph_v2.0/ch/ch_ppocr_mobile_v2.0_cls_infer.tar",
        "507352585040d035da3b1e6374694ad679a850acb0a36a8d0d47984176357717",
    ),
}


def verify(path, expected):
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            raise SystemExit(f"Invalid checksum for {path}. Remove the file and retry setup.")


def install(name):
    if not python(name).exists():
        subprocess.run(["uv", "venv", "--python", "3.11", LOCAL / name], check=True)
    if platform.system() == "Darwin" and platform.machine() == "arm64":
        command = ["sync", APP / name / "requirements-macos.lock"]
    else:
        requirements = "requirements.txt" if name == "pipeline" else "requirements-local.txt"
        command = ["install", "-r", APP / name / requirements]
    subprocess.run(["uv", "pip", *command, "--python", python(name)], check=True)


def install_models():
    LOCAL.mkdir(parents=True, exist_ok=True)
    for name in ("cubicasa", "pipeline", "ocr"):
        install(name)
    checkpoint = APP / "cubicasa/weights/cubicasa5k.pkl"
    checksum = "dd20b4e1bf1d670f2125107b079df06958b1ccd36e49a464ab739aeb00b8e7a2"
    if not checkpoint.exists():
        # A cancelled download must never be treated as a loadable checkpoint.
        checkpoint.parent.mkdir(exist_ok=True)
        with TemporaryDirectory(dir=checkpoint.parent) as temp:
            subprocess.run(
                [
                    "uv",
                    "run",
                    "--no-project",
                    "--python",
                    "3.11",
                    "--with",
                    "gdown==5.2.0",
                    APP / "cubicasa/download_weights.py",
                ],
                cwd=temp,
                check=True,
            )
            downloaded = Path(temp) / "weights" / checkpoint.name
            verify(downloaded, checksum)
            downloaded.replace(checkpoint)
    else:
        verify(checkpoint, checksum)

    models = LOCAL / "models"
    for name, (source, checksum) in OCR.items():
        target = models / name
        target.mkdir(parents=True, exist_ok=True)
        archive = models / Path(source).name
        if not archive.exists():
            partial = archive.with_suffix(".part")
            subprocess.run(
                [
                    "curl",
                    "-fsSL",
                    "--retry",
                    "2",
                    "-o",
                    partial,
                    "https://paddleocr.bj.bcebos.com/" + source,
                ],
                check=True,
            )
            verify(partial, checksum)
            partial.replace(archive)
        verify(archive, checksum)
        with tarfile.open(archive) as tar:
            for member in tar:
                if member.isfile() and Path(member.name).name in {
                    "inference.pdmodel",
                    "inference.pdiparams",
                }:
                    src = tar.extractfile(member)
                    if src is None:
                        raise SystemExit(f"Missing file in OCR archive: {member.name}")
                    with src, (target / Path(member.name).name).open("wb") as dest:
                        shutil.copyfileobj(src, dest)


def setup():
    try:
        install_models()
    except subprocess.CalledProcessError as error:
        raise SystemExit(
            f"{error.cmd[0]} failed during inference setup. Check the output above and retry pnpm setup:inference."
        ) from None


if __name__ == "__main__":
    setup()
