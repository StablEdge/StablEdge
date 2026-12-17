"""``subagent_tool(action="save_report")``：只存本对话的报告，失败一律带码。"""

from __future__ import annotations

import json
import unittest
from typing import Any
from unittest.mock import patch

import httpx

from app.tools import delegate_report_save as report_save

_ROUTE_URL = "http://127.0.0.1/secure/subagent-report/save"


class _FakeProxy:
    def __init__(self, result: dict[str, Any] | None = None, error: BaseException | None = None) -> None:
        self.calls: list[dict[str, str]] = []
        self._result = result or {}
        self._error = error

    async def subagent_report_save(self, *, thread_id: str, worker_id: str) -> dict[str, Any]:
        self.calls.append({"thread_id": thread_id, "worker_id": worker_id})
        if self._error is not None:
            raise self._error
        return self._result


def _status_error(status: int, body: Any) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", _ROUTE_URL)
    content = json.dumps(body).encode() if not isinstance(body, str) else body.encode()
    response = httpx.Response(status, request=request, content=content)
    return httpx.HTTPStatusError("failed", request=request, response=response)


class SaveReportTest(unittest.IsolatedAsyncioTestCase):
    async def _save(self, proxy: _FakeProxy, worker_id: str = "toolu_1", meta: dict | None = None) -> dict:
        with patch.object(report_save, "_proxy", return_value=proxy):
            return json.loads(await report_save.save_report("thread-main", worker_id, meta or {}))

    async def test_saves_this_threads_report_and_returns_relative_path(self) -> None:
        proxy = _FakeProxy({"path": "D:/p/docs/subagent-reports/r.md", "relative_path": "docs/subagent-reports/r.md"})
        payload = await self._save(proxy)
        self.assertTrue(payload["saved"])
        self.assertEqual(payload["relative_path"], "docs/subagent-reports/r.md")
        self.assertIn("docs/subagent-reports/r.md", payload["hint"])
        # thread_id 只取当前主对话，模型传不进别的对话。
        self.assertEqual(proxy.calls, [{"thread_id": "thread-main", "worker_id": "toolu_1"}])

    async def test_requires_worker_id(self) -> None:
        proxy = _FakeProxy()
        payload = await self._save(proxy, worker_id="  ")
        self.assertEqual(payload["error"]["code"], report_save.ERR_WORKER_ID_REQUIRED)
        self.assertEqual(proxy.calls, [])

    async def test_chat_mode_is_rejected_without_calling_host(self) -> None:
        proxy = _FakeProxy()
        payload = await self._save(proxy, meta={"chat_mode": "chat"})
        self.assertEqual(payload["error"]["code"], report_save.ERR_SAVE_AGENT_ONLY)
        self.assertEqual(proxy.calls, [])

    async def test_host_code_is_passed_through(self) -> None:
        error = _status_error(404, {"code": "SUBAGENT_REPORT_NOT_FOUND", "message": "本对话没有这份报告"})
        payload = await self._save(_FakeProxy(error=error))
        self.assertEqual(payload["error"]["code"], "SUBAGENT_REPORT_NOT_FOUND")
        self.assertIn("本对话没有这份报告", payload["error"]["message"])

    async def test_failures_without_code_never_have_empty_reason(self) -> None:
        cases = [
            _status_error(500, "plain text"),
            httpx.ReadTimeout(""),
            httpx.ConnectError(""),
            RuntimeError(""),
        ]
        for error in cases:
            with self.subTest(error=type(error).__name__):
                payload = await self._save(_FakeProxy(error=error))
                self.assertEqual(payload["error"]["code"], report_save.ERR_SAVE_FAILED)
                self.assertTrue(payload["error"]["message"].strip())


if __name__ == "__main__":
    unittest.main()
