"""API adapter for the StablEdge IndexTTS Studio plugin.

Copy this file into an IndexTTS2 checkout and run it with that project's uv
environment. It intentionally does not download code, dependencies, or models.

Binds to loopback by default, which is what the Host-managed local runtime uses.
Pass --allow-remote to serve a LAN/remote address so that other machines can use
this box as an IndexTTS backend; the bearer token is then the only thing standing
between the network and unlimited GPU time, so it is required to be long and is
never defaulted.
"""

from __future__ import annotations

import argparse
import ipaddress
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

import uvicorn
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from starlette.background import BackgroundTask


CONNECTOR_VERSION = "0.2.7"
TESTED_MODEL_REVISION = "740dcaff396282ffb241903d150ac011cd4b1ede"
MODEL_REPOSITORY = "IndexTeam/IndexTTS-2"
REQUIRED_MODEL_FILES = (
    "config.yaml",
    "bpe.model",
    "gpt.pth",
    "s2mel.pth",
    "feat1.pt",
    "feat2.pt",
    "wav2vec2bert_stats.pt",
)
REQUIRED_QWEN_FILES = (
    "config.json",
    "model.safetensors",
    "tokenizer.json",
    "tokenizer_config.json",
)
TESTED_UPSTREAM_REVISION = "13495845e3028f0bb6ca1462ad22aa0e76349e40"
MAX_AUDIO_BYTES = 50 * 1024 * 1024
ALLOWED_AUDIO_SUFFIXES = frozenset({".wav", ".mp3", ".m4a", ".flac", ".ogg"})
MEDIA_TYPE_SUFFIXES = {
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/vnd.wave": ".wav",
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/flac": ".flac",
    "audio/x-flac": ".flac",
    "audio/ogg": ".ogg",
    "application/ogg": ".ogg",
}
# The Host starts this server without a console; a console child such as ffmpeg would
# otherwise get its own visible console window on Windows (0 elsewhere, where it is ignored).
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


@dataclass(frozen=True)
class Settings:
    token: str
    model_dir: Path
    fp16: bool
    deepspeed: bool
    cuda_kernel: bool
    accel: bool
    torch_compile: bool


app = FastAPI(
    title="StablEdge IndexTTS2 Companion",
    version=CONNECTOR_VERSION,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "null",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    expose_headers=[
        "Content-Disposition",
        "X-IndexTTS-Duration-Seconds",
        "X-IndexTTS-Duration-Mode",
        "X-IndexTTS-Generation-Ms",
    ],
)

_settings: Settings | None = None
_tts: Any | None = None
_inference_lock = threading.Lock()


class _SafeStream:
    """stdout/stderr guard for a headless child process.

    Upstream IndexTTS2 code assumes an interactive terminal (tqdm progress
    bars write straight to stderr). When the Host's log pipe is gone, those
    writes raise ``OSError: [Errno 22]`` and abort synthesis mid-request.
    Console output is diagnostics here, never worth failing a request over.
    """

    def __init__(self, stream):
        self._stream = stream

    def __getattr__(self, name):
        return getattr(self._stream, name)

    def write(self, text):
        try:
            return self._stream.write(text)
        except (OSError, ValueError):
            return len(text)

    def flush(self):
        try:
            self._stream.flush()
        except (OSError, ValueError):
            pass


def _log_exception(error: Exception) -> None:
    """Best-effort private diagnostics which must never mask the real error."""
    try:
        diagnostic = "".join(
            traceback.format_exception(type(error), error, error.__traceback__)
        )
    except Exception:
        diagnostic = f"{type(error).__name__}\n"
    try:
        sys.stderr.write(diagnostic)
        sys.stderr.flush()
    except Exception:
        try:
            os.write(2, diagnostic.encode("utf-8", errors="backslashreplace"))
        except OSError:
            pass
    settings = _settings
    if settings is not None:
        try:
            log_path = settings.model_dir.parent / "companion-error.log"
            with log_path.open("a", encoding="utf-8", errors="backslashreplace") as log:
                log.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}]\n")
                log.write(diagnostic)
                log.flush()
        except OSError:
            pass


@app.middleware("http")
async def private_network_access(request, call_next):
    try:
        response = await call_next(request)
    except Exception as error:
        _log_exception(error)
        response = JSONResponse(
            status_code=500,
            content={"detail": f"INDEXTTS_UNHANDLED_ERROR:{type(error).__name__}"},
        )
    if request.headers.get("access-control-request-private-network") == "true":
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


def validate_model_directory(model_dir: Path) -> None:
    missing = [
        name for name in REQUIRED_MODEL_FILES if not (model_dir / name).is_file()
    ]
    qwen_dir = model_dir / "qwen0.6bemo4-merge"
    missing.extend(
        f"qwen0.6bemo4-merge/{name}"
        for name in REQUIRED_QWEN_FILES
        if not (qwen_dir / name).is_file()
    )
    if missing:
        details = ", ".join(missing)
        raise FileNotFoundError(
            f"IndexTTS2 model is incomplete in {model_dir}. Missing: {details}. "
            f"Download {MODEL_REPOSITORY} at revision {TESTED_MODEL_REVISION}."
        )


def require_token(authorization: Annotated[str | None, Header()] = None) -> None:
    if _settings is None:
        raise HTTPException(status_code=503, detail="INDEXTTS_SERVICE_NOT_READY")
    scheme, _, supplied = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(
        supplied, _settings.token
    ):
        raise HTTPException(status_code=401, detail="INDEXTTS_AUTH_REQUIRED")


@app.get("/v1/health", dependencies=[Depends(require_token)])
def health():
    return {
        "status": "ready" if _tts is not None else "starting",
        "model": "IndexTTS2",
        "connector_version": CONNECTOR_VERSION,
        "upstream_revision": TESTED_UPSTREAM_REVISION,
        "model_repository": MODEL_REPOSITORY,
        "model_revision": TESTED_MODEL_REVISION,
        "native_duration_control": False,
        "duration_postprocessing": _ffmpeg_exe() is not None,
    }


@app.post("/v1/synthesize", dependencies=[Depends(require_token)])
def synthesize(
    text: Annotated[str, Form()],
    speaker_audio: Annotated[UploadFile, File()],
    emotion_mode: Annotated[str, Form()] = "speaker",
    emotion_audio: Annotated[UploadFile | None, File()] = None,
    emotion_text: Annotated[str | None, Form()] = None,
    emotion_alpha: Annotated[float, Form(ge=0.0, le=1.0)] = 0.65,
    target_duration_seconds: Annotated[float | None, Form(ge=0.5, le=600.0)] = None,
    rights_confirmed: Annotated[bool, Form()] = False,
):
    if _tts is None:
        raise HTTPException(status_code=503, detail="INDEXTTS_SERVICE_NOT_READY")
    text = text.strip()
    if not text or len(text) > 5000:
        raise HTTPException(status_code=422, detail="INDEXTTS_TEXT_INVALID")
    if not rights_confirmed:
        raise HTTPException(
            status_code=422, detail="INDEXTTS_VOICE_RIGHTS_CONFIRMATION_REQUIRED"
        )
    if emotion_mode not in {"speaker", "audio", "text"}:
        raise HTTPException(status_code=422, detail="INDEXTTS_EMOTION_MODE_INVALID")
    if emotion_mode == "audio" and emotion_audio is None:
        raise HTTPException(status_code=422, detail="INDEXTTS_EMOTION_AUDIO_REQUIRED")
    emotion_text = (emotion_text or "").strip()
    if emotion_mode == "text" and not emotion_text:
        raise HTTPException(status_code=422, detail="INDEXTTS_EMOTION_TEXT_REQUIRED")
    if len(emotion_text) > 500:
        raise HTTPException(status_code=422, detail="INDEXTTS_EMOTION_TEXT_TOO_LONG")

    work_dir = Path(tempfile.mkdtemp(prefix="stabledge-indextts-"))
    try:
        speaker_path = _save_upload(speaker_audio, work_dir, "speaker")
        emotion_path = (
            _save_upload(emotion_audio, work_dir, "emotion")
            if emotion_audio is not None
            else None
        )
        natural_path = work_dir / "generated-natural.wav"
        started = time.perf_counter()
        with _inference_lock:
            _tts.infer(
                spk_audio_prompt=str(speaker_path),
                text=text,
                output_path=str(natural_path),
                emo_audio_prompt=str(emotion_path) if emotion_mode == "audio" else None,
                emo_alpha=emotion_alpha,
                emo_vector=None,
                use_emo_text=emotion_mode == "text",
                emo_text=emotion_text if emotion_mode == "text" else None,
                use_random=False,
                verbose=False,
                max_text_tokens_per_segment=120,
            )
        if not natural_path.is_file():
            raise HTTPException(status_code=500, detail="INDEXTTS_OUTPUT_MISSING")

        output_path = natural_path
        duration_mode = "natural"
        if target_duration_seconds is not None:
            output_path = work_dir / "generated-target-duration.wav"
            _retime_audio(natural_path, output_path, target_duration_seconds)
            duration_mode = "ffmpeg-atempo"

        duration_seconds = _wav_duration(output_path)
        generation_ms = round((time.perf_counter() - started) * 1000)
        return FileResponse(
            output_path,
            media_type="audio/wav",
            filename="indextts-output.wav",
            headers={
                "X-IndexTTS-Duration-Seconds": f"{duration_seconds:.3f}",
                "X-IndexTTS-Duration-Mode": duration_mode,
                "X-IndexTTS-Generation-Ms": str(generation_ms),
            },
            background=BackgroundTask(shutil.rmtree, work_dir, True),
        )
    except HTTPException:
        shutil.rmtree(work_dir, ignore_errors=True)
        raise
    except Exception as error:
        # The response exposes only the class; the Host captures private stderr.
        _log_exception(error)
        shutil.rmtree(work_dir, ignore_errors=True)
        # Do not include input text or local paths in the response.
        raise HTTPException(
            status_code=500,
            detail=f"INDEXTTS_SYNTHESIS_FAILED:{type(error).__name__}",
        ) from error


def _save_upload(upload: UploadFile, directory: Path, stem: str) -> Path:
    media_type = (upload.content_type or "").split(";", 1)[0].strip().lower()
    suffix = MEDIA_TYPE_SUFFIXES.get(media_type)
    # Direct API clients sometimes omit Content-Type. Keep the filename fallback
    # for those clients, but never let a known non-audio type masquerade as WAV.
    if suffix is None and media_type in {"", "application/octet-stream"}:
        suffix = Path(upload.filename or "").suffix.lower()
    if suffix not in ALLOWED_AUDIO_SUFFIXES:
        raise HTTPException(status_code=422, detail="INDEXTTS_AUDIO_TYPE_UNSUPPORTED")
    output = directory / f"{stem}{suffix}"
    written = 0
    with output.open("wb") as handle:
        while chunk := upload.file.read(1024 * 1024):
            written += len(chunk)
            if written > MAX_AUDIO_BYTES:
                raise HTTPException(status_code=413, detail="INDEXTTS_AUDIO_TOO_LARGE")
            handle.write(chunk)
    if written == 0:
        raise HTTPException(status_code=422, detail="INDEXTTS_AUDIO_EMPTY")
    return output


def _wav_duration(path: Path) -> float:
    with wave.open(str(path), "rb") as audio:
        return audio.getnframes() / float(audio.getframerate())


def _retime_audio(source: Path, output: Path, target_seconds: float) -> None:
    ffmpeg = _ffmpeg_exe()
    if ffmpeg is None:
        raise HTTPException(
            status_code=422, detail="INDEXTTS_FFMPEG_REQUIRED_FOR_DURATION"
        )
    source_seconds = _wav_duration(source)
    speed = source_seconds / target_seconds
    if speed < 0.25 or speed > 4.0:
        raise HTTPException(
            status_code=422, detail="INDEXTTS_DURATION_RATIO_OUT_OF_RANGE"
        )
    factors: list[float] = []
    while speed > 2.0:
        factors.append(2.0)
        speed /= 2.0
    while speed < 0.5:
        factors.append(0.5)
        speed /= 0.5
    factors.append(speed)
    filters = ",".join(f"atempo={factor:.8f}" for factor in factors)
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(source),
            "-af",
            filters,
            str(output),
        ],
        check=True,
        timeout=300,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=_CREATE_NO_WINDOW,
    )


def _ffmpeg_exe() -> str | None:
    system = shutil.which("ffmpeg")
    if system is not None:
        return system
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError):
        return None


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="StablEdge IndexTTS2 loopback companion"
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=7861)
    parser.add_argument("--model-dir", default="./checkpoints")
    # STABLEDGE_RUNTIME_TOKEN is the Host contract for any AI runtime companion;
    # the INDEXTTS-specific name is the pre-0.3.1 spelling, kept so a runtime
    # installed by an older Host keeps starting after a plugin upgrade.
    parser.add_argument(
        "--token",
        default=os.environ.get("STABLEDGE_RUNTIME_TOKEN")
        or os.environ.get("STABLEDGE_INDEXTTS_TOKEN", ""),
    )
    parser.add_argument(
        "--allow-remote",
        action="store_true",
        help="allow binding a non-loopback address (required for remote mode)",
    )
    parser.add_argument("--fp16", action="store_true")
    parser.add_argument("--deepspeed", action="store_true")
    parser.add_argument("--cuda-kernel", action="store_true")
    parser.add_argument("--accel", action="store_true")
    parser.add_argument("--torch-compile", action="store_true")
    return parser.parse_args()


def main() -> None:
    global _settings, _tts
    # Headless process hardening, before any model code runs: progress bars
    # off (tqdm >= 4.66 honours TQDM_DISABLE) and console writes can't throw.
    os.environ.setdefault("TQDM_DISABLE", "1")
    sys.stdout = _SafeStream(sys.stdout)
    sys.stderr = _SafeStream(sys.stderr)
    args = _parse_args()
    try:
        address = ipaddress.ip_address(args.host)
    except ValueError as error:
        raise SystemExit("--host must be an IP address, not a hostname") from error
    if not address.is_loopback and not args.allow_remote:
        raise SystemExit(
            "--host must be 127.0.0.1 or ::1 unless --allow-remote is given"
        )
    if len(args.token) < 16:
        raise SystemExit(
            "Set STABLEDGE_RUNTIME_TOKEN or --token to at least 16 characters"
        )
    model_dir = Path(args.model_dir).resolve()
    validate_model_directory(model_dir)
    config = model_dir / "config.yaml"
    # Full model layout was validated above; do not rely on config.yaml alone.

    _settings = Settings(
        token=args.token,
        model_dir=model_dir,
        fp16=args.fp16,
        deepspeed=args.deepspeed,
        cuda_kernel=args.cuda_kernel,
        accel=args.accel,
        torch_compile=args.torch_compile,
    )
    try:
        from indextts.infer_v2 import IndexTTS2
    except Exception as exc:
        raise RuntimeError(
            "Unable to import IndexTTS2. Verify the pinned IndexTTS2 Python "
            "3.11 environment and its dependencies."
        ) from exc

    try:
        _tts = IndexTTS2(
            cfg_path=str(config),
            model_dir=str(model_dir),
            use_fp16=args.fp16,
            use_deepspeed=args.deepspeed,
            use_cuda_kernel=args.cuda_kernel,
            use_accel=args.accel,
            use_torch_compile=args.torch_compile,
        )
    except Exception as exc:
        _settings = None
        _tts = None
        raise RuntimeError(
            f"Unable to load IndexTTS2 from model directory: {model_dir}"
        ) from exc
    uvicorn.run(app, host=args.host, port=args.port, access_log=False)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        raise
