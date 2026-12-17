"""API adapter for the StablEdge Fun-ASR Studio plugin.

Copy this file into a Fun-ASR checkout and run it with that project's Python
environment. It intentionally does not download code, dependencies, or models:
the model directory must already contain the Fun-ASR-Nano checkpoint.

Binds to loopback by default, which is what the Host-managed local runtime uses.
Pass --allow-remote to serve a LAN/remote address so that other machines can use
this box as a Fun-ASR backend; the bearer token is then the only thing standing
between the network and unlimited compute, so it is required to be long and is
never defaulted.
"""

from __future__ import annotations

import argparse
import ipaddress
import os
import secrets
import shutil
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
from fastapi.responses import JSONResponse


CONNECTOR_VERSION = "0.3.0"
TESTED_MODEL_REVISION = "272c57b82523ada6fd87095e955f8e29100979ab"
MODEL_REPOSITORY = "FunAudioLLM/Fun-ASR-Nano-2512"
TESTED_UPSTREAM_REVISION = "53a56d80667320b44a7dd779f5bf8c024b6c30a8"
REQUIRED_MODEL_FILES = (
    "config.yaml",
    "configuration.json",
    "model.pt",
    "multilingual.tiktoken",
)
REQUIRED_QWEN_FILES = (
    "config.json",
    "generation_config.json",
    "merges.txt",
    "tokenizer.json",
    "tokenizer_config.json",
    "vocab.json",
)
# Language names the Nano checkpoint was trained with. The UI sends these
# verbatim; anything else is rejected instead of silently degrading accuracy.
ALLOWED_LANGUAGES = frozenset({"中文", "英文", "日文"})
MAX_AUDIO_BYTES = 256 * 1024 * 1024
MAX_HOTWORDS_CHARS = 500
LONG_AUDIO_THRESHOLD_SECONDS = 120.0
MAX_CHUNK_SECONDS = 60.0
MIN_SILENCE_SECONDS = 1.0
MIN_PREFERRED_CHUNK_SECONDS = 5.0
SILENCE_FRAME_SECONDS = 0.02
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


@dataclass(frozen=True)
class Settings:
    token: str
    model_dir: Path
    device: str


@dataclass(frozen=True)
class AudioPart:
    path: Path
    start_seconds: float
    end_seconds: float | None


app = FastAPI(
    title="StablEdge Fun-ASR Companion",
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
)

_settings: Settings | None = None
_model: Any | None = None
_inference_lock = threading.Lock()


class _SafeStream:
    """stdout/stderr guard for a headless child process.

    Upstream model code assumes an interactive terminal (tqdm progress bars
    write straight to stderr). When the Host's log pipe is gone, those writes
    raise ``OSError: [Errno 22]`` and abort inference mid-request. Console
    output is diagnostics here, never worth failing a request over.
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
            content={"detail": f"FUNASR_UNHANDLED_ERROR:{type(error).__name__}"},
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
    qwen_dir = model_dir / "Qwen3-0.6B"
    missing.extend(
        f"Qwen3-0.6B/{name}"
        for name in REQUIRED_QWEN_FILES
        if not (qwen_dir / name).is_file()
    )
    if missing:
        details = ", ".join(missing)
        raise FileNotFoundError(
            f"Fun-ASR-Nano model is incomplete in {model_dir}. Missing: {details}. "
            f"Download {MODEL_REPOSITORY} at revision {TESTED_MODEL_REVISION}."
        )


def require_token(authorization: Annotated[str | None, Header()] = None) -> None:
    if _settings is None:
        raise HTTPException(status_code=503, detail="FUNASR_SERVICE_NOT_READY")
    scheme, _, supplied = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(
        supplied, _settings.token
    ):
        raise HTTPException(status_code=401, detail="FUNASR_AUTH_REQUIRED")


@app.get("/v1/health", dependencies=[Depends(require_token)])
def health():
    return {
        "status": "ready" if _model is not None else "starting",
        "model": "Fun-ASR-Nano",
        "connector_version": CONNECTOR_VERSION,
        "upstream_revision": TESTED_UPSTREAM_REVISION,
        "model_repository": MODEL_REPOSITORY,
        "model_revision": TESTED_MODEL_REVISION,
        "device": _settings.device if _settings is not None else "unknown",
    }


def _detect_long_silences(waveform: Any, sample_rate: int) -> list[tuple[int, int]]:
    """Return sample ranges whose frame RMS stays quiet for at least one second."""
    import torch

    mono = waveform.float().abs().mean(dim=0)
    frame_size = max(1, round(sample_rate * SILENCE_FRAME_SECONDS))
    frame_count = mono.numel() // frame_size
    if frame_count == 0:
        return []
    frames = mono[: frame_count * frame_size].reshape(frame_count, frame_size)
    rms = torch.sqrt(torch.mean(frames * frames, dim=1))
    reference = float(torch.quantile(rms, 0.95).item()) if rms.numel() else 0.0
    # Relative threshold adapts to quiet recordings; the floor prevents digital
    # near-zero noise from turning every frame into speech.
    threshold = max(1e-4, reference * 0.02)
    silent = (rms <= threshold).tolist()
    minimum_frames = max(1, round(MIN_SILENCE_SECONDS / SILENCE_FRAME_SECONDS))
    ranges: list[tuple[int, int]] = []
    start: int | None = None
    for index, is_silent in enumerate([*silent, False]):
        if is_silent and start is None:
            start = index
        elif not is_silent and start is not None:
            if index - start >= minimum_frames:
                ranges.append(
                    (
                        start * frame_size,
                        min(index * frame_size, waveform.shape[-1]),
                    )
                )
            start = None
    return ranges


def _plan_chunk_ranges(
    total_samples: int,
    sample_rate: int,
    silence_ranges: list[tuple[int, int]],
) -> list[tuple[int, int]]:
    """Prefer silence boundaries while guaranteeing every chunk is <= 60 seconds."""
    import math

    maximum = max(1, round(sample_rate * MAX_CHUNK_SECONDS))
    preferred_minimum = max(1, round(sample_rate * MIN_PREFERRED_CHUNK_SECONDS))
    ranges: list[tuple[int, int]] = []
    cursor = 0
    while cursor < total_samples:
        remaining = total_samples - cursor
        if remaining <= maximum:
            ranges.append((cursor, total_samples))
            break
        required_parts = math.ceil(remaining / maximum)
        ideal_end = cursor + math.ceil(remaining / required_parts)
        hard_end = cursor + maximum
        candidates = [
            silence
            for silence in silence_ranges
            if cursor + preferred_minimum <= silence[0] <= hard_end
            and total_samples - silence[1] >= preferred_minimum
        ]
        if candidates:
            silence_start, silence_end = min(
                candidates, key=lambda silence: abs(silence[0] - ideal_end)
            )
            ranges.append((cursor, silence_start))
            # Remove the >=1 s breathing gap instead of sending it to the model.
            cursor = max(silence_start, silence_end)
        else:
            ranges.append((cursor, ideal_end))
            cursor = ideal_end
    return [(start, end) for start, end in ranges if end > start]


def _save_wave_chunk(waveform: Any, sample_rate: int, output: Path) -> None:
    """Write a dependency-free 16-bit PCM WAV accepted by Fun-ASR."""
    import torch

    pcm = (
        waveform.detach()
        .float()
        .clamp(-1.0, 1.0)
        .mul(32767.0)
        .round()
        .to(dtype=torch.int16)
        .transpose(0, 1)
        .contiguous()
        .cpu()
        .numpy()
    )
    with wave.open(str(output), "wb") as handle:
        handle.setnchannels(int(waveform.shape[0]))
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(pcm.tobytes())


def _prepare_audio_parts(
    audio_path: Path, work_dir: Path
) -> tuple[list[AudioPart], float | None]:
    duration = _audio_duration(audio_path)
    if duration is not None and duration <= LONG_AUDIO_THRESHOLD_SECONDS:
        return [AudioPart(audio_path, 0.0, duration)], duration

    # torchaudio 2.9 delegates loading to the optional TorchCodec package.
    # Fun-ASR does not install TorchCodec, so using torchaudio.load here turns
    # every long recording into an ImportError. SoundFile is already part of
    # the pinned runtime and decodes WAV/MP3/FLAC/OGG without TorchCodec.
    import soundfile
    import torch

    try:
        samples, sample_rate = soundfile.read(
            str(audio_path), dtype="float32", always_2d=True
        )
    except (OSError, RuntimeError, soundfile.LibsndfileError):
        # Keep the previous direct-model path for containers libsndfile cannot
        # decode (notably M4A). This avoids regressing short recordings.
        return [AudioPart(audio_path, 0.0, duration)], duration
    waveform = torch.from_numpy(samples.T.copy())
    if sample_rate <= 0 or waveform.ndim != 2 or waveform.shape[-1] == 0:
        raise ValueError("invalid decoded audio")
    decoded_duration = waveform.shape[-1] / float(sample_rate)
    if decoded_duration <= LONG_AUDIO_THRESHOLD_SECONDS:
        return [AudioPart(audio_path, 0.0, decoded_duration)], decoded_duration

    silence_ranges = _detect_long_silences(waveform, sample_rate)
    ranges = _plan_chunk_ranges(waveform.shape[-1], sample_rate, silence_ranges)
    parts: list[AudioPart] = []
    for index, (start, end) in enumerate(ranges):
        output = work_dir / f"audio-part-{index + 1:04d}.wav"
        _save_wave_chunk(waveform[:, start:end], sample_rate, output)
        parts.append(
            AudioPart(
                path=output,
                start_seconds=start / float(sample_rate),
                end_seconds=end / float(sample_rate),
            )
        )
    return parts, decoded_duration


def _merge_transcripts(texts: list[str]) -> str:
    return "\n".join(text.strip() for text in texts if text and text.strip())


@app.post("/v1/transcribe", dependencies=[Depends(require_token)])
def transcribe(
    audio: Annotated[UploadFile, File()],
    language: Annotated[str | None, Form()] = None,
    itn: Annotated[bool, Form()] = True,
    hotwords: Annotated[str | None, Form()] = None,
):
    if _model is None:
        raise HTTPException(status_code=503, detail="FUNASR_SERVICE_NOT_READY")
    language = (language or "").strip() or None
    if language is not None and language not in ALLOWED_LANGUAGES:
        raise HTTPException(status_code=422, detail="FUNASR_LANGUAGE_UNSUPPORTED")
    hotword_list = _parse_hotwords(hotwords)

    work_dir = Path(tempfile.mkdtemp(prefix="stabledge-funasr-"))
    try:
        audio_path = _save_upload(audio, work_dir, "audio")
        audio_parts, duration = _prepare_audio_parts(audio_path, work_dir)
        started = time.perf_counter()
        texts: list[str] = []
        segments: list[dict[str, Any]] = []
        with _inference_lock:
            for index, part in enumerate(audio_parts):
                kwargs: dict[str, Any] = {
                    "input": [str(part.path)],
                    "cache": {},
                    "batch_size": 1,
                    "itn": itn,
                }
                if language is not None:
                    kwargs["language"] = language
                if hotword_list:
                    kwargs["hotwords"] = hotword_list
                results = _model.generate(**kwargs)
                part_text = str(results[0].get("text", "")) if results else ""
                texts.append(part_text)
                segments.append(
                    {
                        "index": index + 1,
                        "text": part_text,
                        "start": part.start_seconds,
                        "end": part.end_seconds,
                    }
                )
        text = _merge_transcripts(texts)
        generation_ms = round((time.perf_counter() - started) * 1000)
        return {
            "text": text,
            "language": language,
            "itn": itn,
            "duration_seconds": duration,
            "generation_ms": generation_ms,
            "chunk_count": len(audio_parts),
            "chunked": len(audio_parts) > 1,
            "segments": segments,
            "segment_kind": "chunk",
        }
    except HTTPException:
        raise
    except Exception as error:
        # The response exposes only the class; the Host captures private stderr.
        _log_exception(error)
        # Do not include local paths or transcribed content in the response.
        raise HTTPException(
            status_code=500,
            detail=f"FUNASR_TRANSCRIPTION_FAILED:{type(error).__name__}",
        ) from error
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def _parse_hotwords(hotwords: str | None) -> list[str]:
    raw = (hotwords or "").strip()
    if not raw:
        return []
    if len(raw) > MAX_HOTWORDS_CHARS:
        raise HTTPException(status_code=422, detail="FUNASR_HOTWORDS_TOO_LONG")
    seen: list[str] = []
    for chunk in raw.replace("，", ",").replace("、", ",").split(","):
        for word in chunk.split():
            if word and word not in seen:
                seen.append(word)
    return seen[:32]


def _save_upload(upload: UploadFile, directory: Path, stem: str) -> Path:
    media_type = (upload.content_type or "").split(";", 1)[0].strip().lower()
    suffix = MEDIA_TYPE_SUFFIXES.get(media_type)
    # Direct API clients sometimes omit Content-Type. Keep the filename fallback
    # for those clients, but never let a known non-audio type masquerade as WAV.
    if suffix is None and media_type in {"", "application/octet-stream"}:
        suffix = Path(upload.filename or "").suffix.lower()
    if suffix not in ALLOWED_AUDIO_SUFFIXES:
        raise HTTPException(status_code=422, detail="FUNASR_AUDIO_TYPE_UNSUPPORTED")
    output = directory / f"{stem}{suffix}"
    written = 0
    with output.open("wb") as handle:
        while chunk := upload.file.read(1024 * 1024):
            written += len(chunk)
            if written > MAX_AUDIO_BYTES:
                raise HTTPException(status_code=413, detail="FUNASR_AUDIO_TOO_LARGE")
            handle.write(chunk)
    if written == 0:
        raise HTTPException(status_code=422, detail="FUNASR_AUDIO_EMPTY")
    return output


def _audio_duration(path: Path) -> float | None:
    """Duration in seconds; best-effort so it never fails a request."""
    if path.suffix == ".wav":
        try:
            with wave.open(str(path), "rb") as handle:
                return handle.getnframes() / float(handle.getframerate())
        except (OSError, wave.Error):
            return None
    try:
        import soundfile

        info = soundfile.info(str(path))
        if info.samplerate:
            return info.frames / float(info.samplerate)
    except (OSError, RuntimeError, soundfile.LibsndfileError):
        return None
    return None


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="StablEdge Fun-ASR loopback companion"
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=7862)
    parser.add_argument("--model-dir", default="./model")
    # STABLEDGE_RUNTIME_TOKEN is the Host contract for any AI runtime companion.
    parser.add_argument(
        "--token", default=os.environ.get("STABLEDGE_RUNTIME_TOKEN", "")
    )
    parser.add_argument(
        "--allow-remote",
        action="store_true",
        help="allow binding a non-loopback address (required for remote mode)",
    )
    parser.add_argument(
        "--gpu",
        action="store_true",
        help="run inference on CUDA (falls back to CPU when unavailable)",
    )
    return parser.parse_args()


def _pick_device(wants_gpu: bool) -> str:
    if not wants_gpu:
        return "cpu"
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda:0"
    except Exception:
        pass
    return "cpu"


def main() -> None:
    global _settings, _model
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
    device = _pick_device(args.gpu)
    _settings = Settings(token=args.token, model_dir=model_dir, device=device)
    try:
        from funasr import AutoModel
    except Exception as exc:
        raise RuntimeError(
            "Unable to import funasr. Verify the pinned Fun-ASR Python 3.11 "
            "environment and its dependencies."
        ) from exc
    try:
        # The Host launches this script with the Fun-ASR checkout as the
        # working directory, so ./model.py is the pinned upstream model code.
        _model = AutoModel(
            model=str(model_dir),
            trust_remote_code=True,
            remote_code="./model.py",
            device=device,
            disable_update=True,
        )
    except Exception as exc:
        _settings = None
        _model = None
        raise RuntimeError(
            f"Unable to load Fun-ASR-Nano from model directory: {model_dir}"
        ) from exc
    uvicorn.run(app, host=args.host, port=args.port, access_log=False)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        raise
