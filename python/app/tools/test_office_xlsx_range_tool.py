"""office read_range（批 4）的工具层测试：patch `_proxy` 隔离宿主，只验证参数转发和输出格式。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.office_xlsx.range_constants import XLSX_READ_RANGE_ERROR_PREFIX, XLSX_READ_RANGE_MAX_CELLS
from app.tools.office_tool import _dispatch_office
from app.tools.office_xlsx_range_tool import column_label, format_range_result

_RESULT = {
    "sheetId": "s1",
    "sheetName": "Data",
    "sheets": ["Data", "汇总"],
    "range": "A1:C2",
    "requested": "A1:C2",
    "truncated": False,
    "rows": [
        {"r": 0, "cells": [{"c": 0, "s": 0, "t": "s", "v": "名称"}, {"c": 2, "s": 0, "t": "n", "v": "3", "n": 3}]},
        {
            "r": 1,
            "cells": [
                {"c": 1, "s": 0, "t": "n", "v": "6", "n": 6, "f": "SUM(A1:A2)"},
                {"c": 2, "s": 0, "t": "s", "v": ""},
            ],
        },
    ],
}


class ColumnLabelTests(unittest.TestCase):
    def test_labels(self):
        self.assertEqual(column_label(0), "A")
        self.assertEqual(column_label(25), "Z")
        self.assertEqual(column_label(26), "AA")
        self.assertEqual(column_label(16383), "XFD")


class FormatTests(unittest.TestCase):
    def test_one_line_per_non_empty_cell(self):
        text = format_range_result(_RESULT)
        lines = text.split("\n")
        self.assertEqual(lines[:3], ["sheet: Data", "sheets: Data, 汇总", "range: A1:C2"])
        self.assertIn("cell\tvalue\tformula", lines)
        self.assertIn("A1\t名称", lines)
        self.assertIn("C1\t3", lines)
        self.assertIn("B2\t6\t=SUM(A1:A2)", lines)
        self.assertNotIn("C2\t", text)

    def test_truncated_and_escape(self):
        result = {
            **_RESULT,
            "truncated": True,
            "requested": "A1:A99999",
            "rows": [{"r": 0, "cells": [{"c": 0, "v": "a\tb\nc"}]}],
        }
        text = format_range_result(result)
        self.assertIn(f"at most {XLSX_READ_RANGE_MAX_CELLS} cells", text)
        self.assertIn("requested A1:A99999", text)
        self.assertIn("A1\ta\\tb\\nc", text)

    def test_empty_range(self):
        text = format_range_result({**_RESULT, "rows": []})
        self.assertTrue(text.endswith("(no non-empty cells in range)"))


class DispatchTests(unittest.IsolatedAsyncioTestCase):
    async def test_forwards_path_range_sheet(self):
        proxy = AsyncMock()
        proxy.office_xlsx_read_range = AsyncMock(return_value=_RESULT)
        with patch("app.tools.office_xlsx_range_tool._proxy", return_value=proxy):
            text = await _dispatch_office("read_range", path="a.xlsx", range="A1:C2", sheet="Data")
        proxy.office_xlsx_read_range.assert_awaited_once()
        args, kwargs = proxy.office_xlsx_read_range.await_args
        self.assertEqual(args, ("a.xlsx", "A1:C2"))
        self.assertEqual(kwargs["sheet"], "Data")
        self.assertIn("B2\t6\t=SUM(A1:A2)", text)

    async def test_sheet_defaults_to_none(self):
        proxy = AsyncMock()
        proxy.office_xlsx_read_range = AsyncMock(return_value=_RESULT)
        with patch("app.tools.office_xlsx_range_tool._proxy", return_value=proxy):
            await _dispatch_office("read_range", path="a.xlsx", range="A1")
        self.assertIsNone(proxy.office_xlsx_read_range.await_args.kwargs["sheet"])

    async def test_host_error_becomes_text(self):
        proxy = AsyncMock()
        proxy.office_xlsx_read_range = AsyncMock(side_effect=RuntimeError("[OFFICE_SHEET_NOT_FOUND] sheet X"))
        with patch("app.tools.office_xlsx_range_tool._proxy", return_value=proxy):
            text = await _dispatch_office("read_range", path="a.xlsx", range="A1", sheet="X")
        self.assertTrue(text.startswith(XLSX_READ_RANGE_ERROR_PREFIX))
        self.assertIn("OFFICE_SHEET_NOT_FOUND", text)


if __name__ == "__main__":
    unittest.main()
