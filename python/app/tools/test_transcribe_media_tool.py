"""transcribe_media 工具：宿主转发、结果排版、错误映射（含越权拒绝、未开通、取消）、工具面登记。"""

from __future__ import annotations

import json
import unittest
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.agent.services.mode_policy import CHAT_ALLOWED_TOOLS, READONLY_TOOLS
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    is_tool_allowed_unattended,
)
from app.runtime.context import current_thread_id
from app.tools import transcribe_media_tool
from app.tools.deferred_tool_constants import DEFERRED_TOOL_SUMMARIES
from app.tools.media_transcribe_constants import (
    HOST_JOB_TIMEOUT_SECONDS,
    REQUEST_TIMEOUT_SECONDS,
    ROUTE_MEDIA_TRANSCRIBE,
    TRANSCRIBE_MEDIA_TOOL_NAME,
)

THREAD = "thread-media"
GATEWAY = "http://gateway"


def _status_error(status: int, body: Any) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", f"{GATEWAY}{ROUTE_MEDIA_TRANSCRIBE}")
    content = body if isinstance(body, bytes) else json.dumps(body).encode()
    response = httpx.Response(status, content=content, request=request)
    return httpx.HTTPStatusError("gateway error", request=request, response=response)


def _job_error(code: str, message: str, *, asr_code: str | None = None, retryable: bool = False) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message, "retryable": retryable}
    if asr_code:
        error["asr_code"] = asr_code
    return {"success": False, "error": error}


class ToolCallTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.token = current_thread_id.set(THREAD)

    def tearDown(self) -> None:
        current_thread_id.reset(self.token)

    async def _invoke(self, proxy: MagicMock, args: dict[str, Any]) -> str:
        with patch.object(transcribe_media_tool, "_proxy", return_value=proxy):
            return await transcribe_media_tool.transcribe_media.ainvoke(args)

    async def test_forwards_arguments_and_returns_inline_text_without_speakers(self) -> None:
        proxy = MagicMock()
        proxy.media_transcribe = AsyncMock(
            return_value={
                "success": True,
                "output": "text",
                "diarization": "off",
                "timestamps": False,
                "duration_seconds": 12.5,
                "segments": 1,
                "chars": 4,
                "speakers_per_segment": False,
                "speakers": [],
                "text": "大家好。",
                "exports": [],
                "export_errors": [],
                "warnings": [],
            }
        )
        out = await self._invoke(proxy, {"path": "录音/会议.m4a", "language": " zh "})
        proxy.media_transcribe.assert_awaited_once_with(
            thread_id=THREAD,
            path="录音/会议.m4a",
            speakers=False,
            timestamps=False,
            formats=[],
            start=None,
            end=None,
            output=None,
            language="zh",
            save_to=None,
        )
        summary, transcript = out.split("\n---\n", 1)
        self.assertIn("12.5 s", summary)
        self.assertIn("speakers=off", summary)
        self.assertIn("timestamps=off", summary)
        self.assertNotIn("note:", summary)
        self.assertNotIn("files:", summary)
        self.assertEqual(transcript, "大家好。")

    async def test_speakers_timestamps_exports_and_trim_are_forwarded(self) -> None:
        proxy = MagicMock()
        proxy.media_transcribe = AsyncMock(
            return_value={
                "success": True,
                "output": "timestamps",
                "diarization": "on",
                "timestamps": True,
                "duration_seconds": 3600.0,
                "segments": 1,
                "chars": 30,
                "speakers_per_segment": False,
                "speakers": ["SPK0", "SPK1"],
                "trimmed": {"start": 60.0, "end": 180.0},
                "text": "[001:00.07 - 001:02.35] SPK0: 大家好。",
                "exports": [{"format": "srt", "path": "D:/proj/transcripts/会议_60-180.srt"}],
                "export_errors": [
                    {"format": "vtt", "code": "MEDIA_TRANSCRIBE_EXPORT_UNAVAILABLE", "message": "缺少时间"}
                ],
                "warnings": ["trim_clamped"],
            }
        )
        args = {
            "path": "会议.mp4",
            "speakers": True,
            "timestamps": True,
            "formats": ["srt", "vtt"],
            "start": "01:00",
            "end": " 180 ",
        }
        out = await self._invoke(proxy, args)
        proxy.media_transcribe.assert_awaited_once_with(
            thread_id=THREAD,
            path="会议.mp4",
            speakers=True,
            timestamps=True,
            formats=["srt", "vtt"],
            start="01:00",
            end="180",
            output=None,
            language=None,
            save_to=None,
        )
        summary, transcript = out.split("\n---\n", 1)
        self.assertIn("speakers=on", summary)
        self.assertIn("trimmed 60.0-180.0 s", summary)
        self.assertIn("note: end was past the end of the media", summary)
        self.assertIn("files:\n- srt: D:/proj/transcripts/会议_60-180.srt", summary)
        self.assertIn("export_error: vtt: MEDIA_TRANSCRIBE_EXPORT_UNAVAILABLE: 缺少时间", summary)
        self.assertEqual(transcript, "[001:00.07 - 001:02.35] SPK0: 大家好。")

    async def test_legacy_output_is_forwarded_only_when_given(self) -> None:
        proxy = MagicMock()
        proxy.media_transcribe = AsyncMock(return_value={"success": True, "text": "x"})
        await self._invoke(proxy, {"path": "a.wav", "output": "timestamps"})
        self.assertEqual(proxy.media_transcribe.await_args.kwargs["output"], "timestamps")

    async def test_saved_result_returns_preview_and_path(self) -> None:
        proxy = MagicMock()
        proxy.media_transcribe = AsyncMock(
            return_value={
                "success": True,
                "output": "speakers",
                "diarization": "on",
                "duration_seconds": 5400.0,
                "segments": 2,
                "chars": 30000,
                "speakers_per_segment": True,
                "preview": "P1-SPK0：开始",
                "saved_to": "D:/proj/transcripts/会议.md",
                "warnings": ["speakers_per_segment", "speaker_missing"],
            }
        )
        out = await self._invoke(proxy, {"path": "会议.mp4", "speakers": True})
        self.assertIn("saved_to: D:/proj/transcripts/会议.md", out)
        self.assertIn("note: the media was split into segments", out)
        self.assertIn("note: speakers were requested", out)
        self.assertIn("P1-SPK0：开始", out)
        self.assertIn("preview only", out)

    async def test_save_error_is_reported_with_full_text(self) -> None:
        proxy = MagicMock()
        proxy.media_transcribe = AsyncMock(
            return_value={
                "success": True,
                "output": "text",
                "duration_seconds": 1.0,
                "segments": 1,
                "chars": 2,
                "text": "全文",
                "save_error": {"code": "MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED", "message": "写不进去"},
            }
        )
        out = await self._invoke(proxy, {"path": "a.wav", "save_to": "out.md"})
        self.assertIn("save_error: MEDIA_TRANSCRIBE_OUTPUT_WRITE_FAILED", out)
        self.assertTrue(out.endswith("全文"))

    async def test_disabled_capability_is_explained(self) -> None:
        proxy = MagicMock()
        message = "语音识别未开通：请联系管理员开通"
        body = _job_error("MEDIA_TRANSCRIBE_DISABLED", message, asr_code="VOICE_ASR_DISABLED")
        proxy.media_transcribe = AsyncMock(side_effect=_status_error(403, body))
        out = await self._invoke(proxy, {"path": "a.wav"})
        self.assertEqual(out, f"[error] MEDIA_TRANSCRIBE_DISABLED (VOICE_ASR_DISABLED): {message}")

    async def test_out_of_workspace_path_is_rejected_by_host(self) -> None:
        proxy = MagicMock()
        # 宿主统一安全错误体（SecurityError::error_body）：只有 type / message，没有 code。
        message = "Path traversal blocked: C:/Windows/secret.wav"
        body = {"success": False, "error": {"type": "PathTraversal", "message": message}}
        proxy.media_transcribe = AsyncMock(side_effect=_status_error(403, body))
        out = await self._invoke(proxy, {"path": "C:/Windows/secret.wav"})
        self.assertEqual(out, f"[error] PathTraversal: {message}")

    async def test_retryable_and_unstructured_errors(self) -> None:
        proxy = MagicMock()
        body = _job_error("MEDIA_TRANSCRIBE_TIMEOUT", "转写超过总时限", retryable=True)
        proxy.media_transcribe = AsyncMock(side_effect=_status_error(504, body))
        out = await self._invoke(proxy, {"path": "a.wav"})
        self.assertTrue(out.startswith("[error] MEDIA_TRANSCRIBE_TIMEOUT: 转写超过总时限"))
        self.assertIn("重试", out)
        proxy.media_transcribe = AsyncMock(side_effect=_status_error(502, b"<html>bad gateway</html>"))
        self.assertEqual(await self._invoke(proxy, {"path": "a.wav"}), "[error] HTTP 502")

    async def test_cancelled_and_unreachable_gateway(self) -> None:
        proxy = MagicMock()
        body = _job_error("MEDIA_TRANSCRIBE_CANCELLED", "转写已取消")
        proxy.media_transcribe = AsyncMock(side_effect=_status_error(499, body))
        self.assertEqual(await self._invoke(proxy, {"path": "a.wav"}), "[error] MEDIA_TRANSCRIBE_CANCELLED: 转写已取消")
        proxy.media_transcribe = AsyncMock(side_effect=httpx.ConnectError("refused"))
        out = await self._invoke(proxy, {"path": "a.wav"})
        self.assertTrue(out.startswith("[error] MEDIA_TRANSCRIBE_GATEWAY_UNAVAILABLE"))

    async def test_invalid_output_or_format_is_rejected_by_schema(self) -> None:
        proxy = MagicMock()
        proxy.media_transcribe = AsyncMock()
        with self.assertRaises(Exception):  # noqa: B017 -- pydantic 校验错误类型随版本变化
            await self._invoke(proxy, {"path": "a.wav", "output": "srt"})
        with self.assertRaises(Exception):  # noqa: B017
            await self._invoke(proxy, {"path": "a.wav", "formats": ["docx"]})
        proxy.media_transcribe.assert_not_awaited()


class ProxyTests(unittest.IsolatedAsyncioTestCase):
    async def test_proxy_posts_to_route_with_long_timeout(self) -> None:
        from app.security_proxy import RustSecurityProxy

        proxy = RustSecurityProxy(GATEWAY)
        with patch.object(RustSecurityProxy, "_post_json", AsyncMock(return_value={"success": True})) as post:
            await proxy.media_transcribe(thread_id=THREAD, path="a.wav", save_to="b.md")
            await proxy.media_transcribe(
                thread_id=THREAD,
                path="a.wav",
                speakers=True,
                timestamps=True,
                formats=["srt", "json"],
                start="60",
                end="01:30",
                output="timestamps",
                language="zh",
            )
        first, second = post.await_args_list
        basic = {"thread_id": THREAD, "path": "a.wav", "speakers": False, "timestamps": False, "save_to": "b.md"}
        self.assertEqual(first.args, (ROUTE_MEDIA_TRANSCRIBE, basic, REQUEST_TIMEOUT_SECONDS))
        self.assertEqual(
            second.args[1],
            {
                "thread_id": THREAD,
                "path": "a.wav",
                "speakers": True,
                "timestamps": True,
                "formats": ["srt", "json"],
                "start": "60",
                "end": "01:30",
                "output": "timestamps",
                "language": "zh",
            },
        )
        self.assertGreater(REQUEST_TIMEOUT_SECONDS, HOST_JOB_TIMEOUT_SECONDS)


class RegistrationTests(unittest.TestCase):
    def test_deferred_and_not_available_in_chat_or_read_only(self) -> None:
        self.assertIn(TRANSCRIBE_MEDIA_TOOL_NAME, DEFERRED_TOOL_SUMMARIES)
        self.assertNotIn(TRANSCRIBE_MEDIA_TOOL_NAME, READONLY_TOOLS)
        self.assertNotIn(TRANSCRIBE_MEDIA_TOOL_NAME, CHAT_ALLOWED_TOOLS)

    def test_needs_safety_confirmation_when_the_switch_is_on(self) -> None:
        args = {"path": "a.wav"}
        self.assertTrue(requires_agent_safety_confirmation(TRANSCRIBE_MEDIA_TOOL_NAME, args, True))
        self.assertFalse(requires_agent_safety_confirmation(TRANSCRIBE_MEDIA_TOOL_NAME, args, False))

    def test_unattended_runs_need_full_profile_or_allowlist(self) -> None:
        name = TRANSCRIBE_MEDIA_TOOL_NAME
        self.assertFalse(is_tool_allowed_unattended(name, UNATTENDED_PROFILE_READ_ONLY, None))
        self.assertFalse(is_tool_allowed_unattended(name, UNATTENDED_PROFILE_WORKSPACE_WRITE, None))
        self.assertTrue(is_tool_allowed_unattended(name, UNATTENDED_PROFILE_FULL, None))
        self.assertTrue(is_tool_allowed_unattended(name, UNATTENDED_PROFILE_READ_ONLY, [name]))
