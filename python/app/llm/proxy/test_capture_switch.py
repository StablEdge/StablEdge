"""模型请求记录：运行期开关、落盘目录与用量补记。"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.api.diagnostics_routes import LlmCaptureUpdate, get_llm_capture, update_llm_capture
from app.llm.proxy import capture_switch
from app.llm.proxy.context_dump import dump_full_context, message_usage, note_capture_usage, record_round_usage
from app.llm.proxy.request import _capture_request_payload
from app.primitives.messages import AIMessageChunk

_PAYLOAD = {
    "conversation_id": "t-1",
    "messages": [{"role": "system", "content": "s"}, {"role": "user", "content": "u"}],
}
_USAGE = {"input_tokens": 1200, "output_tokens": 30, "cache_read_tokens": 1000, "cache_creation_tokens": 0}


class CaptureSwitchTests(unittest.TestCase):
    def setUp(self) -> None:
        self._env = patch.dict("os.environ", {}, clear=False)
        self._env.start()
        for key in (capture_switch.CAPTURE_ENV, capture_switch.CAPTURE_DIR_ENV, capture_switch.LOG_DIR_ENV):
            capture_switch.os.environ.pop(key, None)
        capture_switch.set_capture_enabled(False)

    def tearDown(self) -> None:
        capture_switch.set_capture_enabled(False)
        self._env.stop()

    def test_runtime_toggle(self) -> None:
        self.assertFalse(capture_switch.capture_enabled())
        self.assertTrue(capture_switch.set_capture_enabled(True))
        self.assertFalse(capture_switch.set_capture_enabled(False))

    def test_env_forced_cannot_be_turned_off(self) -> None:
        capture_switch.os.environ[capture_switch.CAPTURE_ENV] = "1"
        self.assertTrue(capture_switch.env_forced())
        self.assertTrue(capture_switch.set_capture_enabled(False))

    def test_dir_prefers_explicit_then_log_dir(self) -> None:
        self.assertEqual(capture_switch.capture_dir(), Path(capture_switch.DEV_FALLBACK_DIR))
        capture_switch.os.environ[capture_switch.LOG_DIR_ENV] = "logs"
        self.assertEqual(capture_switch.capture_dir(), Path("logs") / capture_switch.CAPTURE_SUBDIR)
        capture_switch.os.environ[capture_switch.CAPTURE_DIR_ENV] = "explicit"
        self.assertEqual(capture_switch.capture_dir(), Path("explicit"))

    def test_disabled_writes_nothing(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            capture_switch.os.environ[capture_switch.CAPTURE_DIR_ENV] = td
            self.assertIsNone(_capture_request_payload("u", dict(_PAYLOAD), stream=True))
            self.assertEqual(list(Path(td).iterdir()), [])

    def test_enabled_writes_round_and_usage(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            capture_switch.os.environ[capture_switch.CAPTURE_DIR_ENV] = td
            capture_switch.set_capture_enabled(True)
            out = _capture_request_payload("u", dict(_PAYLOAD), stream=True)
            assert out is not None
            note_capture_usage(out, message_usage(AIMessageChunk(content="", response_metadata={"usage": _USAGE})))
            index = json.loads((out.parent / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(index["rounds"][0]["usage"], _USAGE)


class RoundUsageTests(unittest.TestCase):
    def test_missing_entry_returns_false(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = dump_full_context(Path(td), dict(_PAYLOAD), url="u", stream=False)
            assert out is not None
            self.assertFalse(record_round_usage(out.parent / "round-9999.json", _USAGE))

    def test_no_usage_is_noop(self) -> None:
        self.assertIsNone(message_usage(AIMessageChunk(content="x")))
        note_capture_usage(None, _USAGE)
        note_capture_usage(Path("nowhere/round-0001.json"), None)


class DiagnosticsRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncTearDown(self) -> None:
        capture_switch.set_capture_enabled(False)

    async def test_put_then_get(self) -> None:
        with patch.dict("os.environ", {}, clear=False):
            capture_switch.os.environ.pop(capture_switch.CAPTURE_ENV, None)
            updated = await update_llm_capture(LlmCaptureUpdate(enabled=True))
            self.assertTrue(updated.data.enabled)
            self.assertFalse(updated.data.env_forced)
            current = await get_llm_capture()
            self.assertTrue(current.data.enabled)
            self.assertTrue(Path(current.data.directory).is_absolute())


if __name__ == "__main__":
    unittest.main()
