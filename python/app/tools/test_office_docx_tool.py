from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, patch

from app.runtime.context import current_thread_id
from app.tools.office_docx_tool import office_docx


class OfficeDocxToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_inspect_uses_security_proxy(self) -> None:
        proxy = AsyncMock()
        proxy.office_docx_inspect = AsyncMock(return_value={"blocks": []})
        token = current_thread_id.set("thread-docx")
        try:
            with patch("app.tools.office_docx_tool._proxy", return_value=proxy):
                result = await office_docx.ainvoke(
                    {
                        "action": "inspect",
                        "path": "report.docx",
                        "action_name": "读取文档",
                        "change_set_json": "",
                        "title": "",
                    }
                )
        finally:
            current_thread_id.reset(token)

        self.assertEqual(json.loads(result)["blocks"], [])
        proxy.office_docx_inspect.assert_awaited_once_with("report.docx", thread_id="thread-docx")

    async def test_apply_parses_change_set(self) -> None:
        proxy = AsyncMock()
        proxy.office_docx_apply = AsyncMock(return_value={"success": True})
        token = current_thread_id.set("thread-docx")
        try:
            with patch("app.tools.office_docx_tool._proxy", return_value=proxy):
                result = await office_docx.ainvoke(
                    {
                        "action": "apply_changes",
                        "path": "report.docx",
                        "action_name": "更新段落",
                        "change_set_json": '{"doc_kind":"docx","ops":[]}',
                        "title": "",
                    }
                )
        finally:
            current_thread_id.reset(token)

        self.assertTrue(json.loads(result)["success"])
        proxy.office_docx_apply.assert_awaited_once_with(
            "report.docx",
            {"doc_kind": "docx", "ops": []},
            thread_id="thread-docx",
            action_name="更新段落",
        )
