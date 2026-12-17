from __future__ import annotations

import contextlib
import importlib.util
import io
import sys
import tempfile
import types
import unittest
import wave
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

sys.dont_write_bytecode = True


class _FakeIndexTTS2:
    pass


fake_infer = types.ModuleType("indextts.infer_v2")
fake_infer.IndexTTS2 = _FakeIndexTTS2
sys.modules.setdefault("indextts", types.ModuleType("indextts"))
sys.modules["indextts.infer_v2"] = fake_infer

ROOT = Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "payload/resources/companion/stabledge_indextts_api.py"
SPEC = importlib.util.spec_from_file_location("stabledge_indextts_api", MODULE_PATH)
assert SPEC and SPEC.loader
api = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = api
SPEC.loader.exec_module(api)


def write_silence(path: Path, seconds: float, rate: int = 16_000) -> None:
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes(b"\0\0" * round(seconds * rate))


def silence_bytes(seconds: float = 0.2, rate: int = 16_000) -> bytes:
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes(b"\0\0" * round(seconds * rate))
    return output.getvalue()


class FakeTTS:
    def infer(self, *, output_path, **_kwargs):
        write_silence(Path(output_path), 0.25)
        return output_path


class FailingTTS:
    def infer(self, **_kwargs):
        raise OSError("private diagnostic detail")


class BrokenStderr:
    def write(self, _text):
        raise OSError("closed pipe")

    def flush(self):
        raise OSError("closed pipe")


class CompanionTests(unittest.TestCase):
    def test_wav_duration(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "one-second.wav"
            write_silence(path, 1.0)
            self.assertAlmostEqual(api._wav_duration(path), 1.0, places=3)

    def test_upload_rejects_unsupported_extension(self):
        upload = api.UploadFile(
            filename="voice.exe",
            file=io.BytesIO(b"not audio"),
            headers={"content-type": "application/octet-stream"},
        )
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(api.HTTPException) as raised:
                api._save_upload(upload, Path(directory), "speaker")
        self.assertEqual(raised.exception.detail, "INDEXTTS_AUDIO_TYPE_UNSUPPORTED")

    def test_upload_uses_media_type_instead_of_manifest_filename(self):
        upload = api.UploadFile(
            filename="speaker.wav",
            file=io.BytesIO(b"mp3 bytes"),
            headers={"content-type": "audio/mpeg"},
        )
        with tempfile.TemporaryDirectory() as directory:
            output = api._save_upload(upload, Path(directory), "speaker")
            self.assertEqual(output.suffix, ".mp3")
            self.assertEqual(output.read_bytes(), b"mp3 bytes")

    def test_upload_rejects_non_audio_media_type_even_with_wav_filename(self):
        upload = api.UploadFile(
            filename="speaker.wav",
            file=io.BytesIO(b"not audio"),
            headers={"content-type": "image/png"},
        )
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(api.HTTPException) as raised:
                api._save_upload(upload, Path(directory), "speaker")
        self.assertEqual(raised.exception.detail, "INDEXTTS_AUDIO_TYPE_UNSUPPORTED")

    def test_token_is_required_and_compared(self):
        original = api._settings
        api._settings = api.Settings(
            token="0123456789abcdef",
            model_dir=Path("."),
            fp16=False,
            deepspeed=False,
            cuda_kernel=False,
            accel=False,
            torch_compile=False,
        )
        try:
            api.require_token("Bearer 0123456789abcdef")
            with self.assertRaises(api.HTTPException) as raised:
                api.require_token("Bearer wrong-token")
            self.assertEqual(raised.exception.status_code, 401)
        finally:
            api._settings = original

    def test_synthesize_returns_wav_without_exposing_input(self):
        original_settings, original_tts = api._settings, api._tts
        api._settings = api.Settings(
            token="0123456789abcdef",
            model_dir=Path("."),
            fp16=False,
            deepspeed=False,
            cuda_kernel=False,
            accel=False,
            torch_compile=False,
        )
        api._tts = FakeTTS()
        try:
            response = TestClient(api.app).post(
                "/v1/synthesize",
                headers={"Authorization": "Bearer 0123456789abcdef"},
                data={
                    "text": "不会进入响应的测试文本",
                    "emotion_mode": "speaker",
                    "emotion_alpha": "0.65",
                    "rights_confirmed": "true",
                },
                files={"speaker_audio": ("voice.wav", silence_bytes(), "audio/wav")},
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["content-type"], "audio/wav")
            self.assertEqual(response.headers["x-indextts-duration-mode"], "natural")
            self.assertGreater(len(response.content), 100)
            self.assertNotIn("测试文本", response.text)
        finally:
            api._settings, api._tts = original_settings, original_tts

    def test_synthesis_failure_logs_traceback_but_sanitizes_response(self):
        original_settings, original_tts = api._settings, api._tts
        with tempfile.TemporaryDirectory() as directory:
            model_dir = Path(directory) / "model"
            model_dir.mkdir()
            api._settings = api.Settings(
                token="0123456789abcdef",
                model_dir=model_dir,
                fp16=False,
                deepspeed=False,
                cuda_kernel=False,
                accel=False,
                torch_compile=False,
            )
            api._tts = FailingTTS()
            stderr = io.StringIO()
            try:
                with contextlib.redirect_stderr(stderr):
                    response = TestClient(api.app).post(
                        "/v1/synthesize",
                        headers={"Authorization": "Bearer 0123456789abcdef"},
                        data={
                            "text": "private input",
                            "emotion_mode": "speaker",
                            "rights_confirmed": "true",
                        },
                        files={
                            "speaker_audio": (
                                "voice.wav",
                                silence_bytes(),
                                "audio/wav",
                            )
                        },
                    )
                self.assertEqual(response.status_code, 500)
                self.assertEqual(
                    response.json()["detail"], "INDEXTTS_SYNTHESIS_FAILED:OSError"
                )
                self.assertNotIn("private diagnostic detail", response.text)
                self.assertIn("OSError: private diagnostic detail", stderr.getvalue())
                private_log = Path(directory) / "companion-error.log"
                self.assertIn("private diagnostic detail", private_log.read_text("utf-8"))
            finally:
                api._settings, api._tts = original_settings, original_tts

    def test_diagnostic_failure_never_masks_original_error(self):
        with (
            mock.patch.object(api.sys, "stderr", BrokenStderr()),
            mock.patch.object(api.os, "write", side_effect=OSError("closed fd")),
        ):
            api._log_exception(OSError("original failure"))

    def test_safe_stream_swallows_pipe_errors_from_progress_bars(self):
        stream = api._SafeStream(BrokenStderr())
        text = "50%|█████     |"
        self.assertEqual(stream.write(text), len(text))
        stream.flush()  # 不应抛出

    def test_safe_stream_delegates_to_working_stream(self):
        backing = io.StringIO()
        stream = api._SafeStream(backing)
        stream.write("hello")
        stream.flush()
        self.assertEqual(backing.getvalue(), "hello")


if __name__ == "__main__":
    unittest.main()
