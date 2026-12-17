from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from app.tools.office_read_tool import office_read


@pytest.mark.asyncio
async def test_office_read_routes_docx_by_extension():
    proxy = AsyncMock()
    proxy.office_docx_inspect = AsyncMock(return_value={"blocks": [{"kind": "paragraph", "text": "标题"}]})
    with patch("app.tools.office_read_tool._proxy", return_value=proxy):
        result = await office_read.ainvoke({"path": "report.docx"})

    assert "标题" in result
    proxy.office_docx_inspect.assert_awaited_once()


def _xlsx_sheet(**overrides):
    sheet = {
        "sheetId": "s1",
        "name": "Sheet1",
        "visibility": "visible",
        "rowCount": 2,
        "colCount": 2,
        "freezeRows": 0,
        "freezeCols": 0,
        "merges": [],
        "mergeCount": 0,
        "cells": [{"ref": "A1", "value": "姓名", "formula": None}],
        "truncated": False,
    }
    sheet.update(overrides)
    return sheet


async def _read_xlsx(summary):
    proxy = AsyncMock()
    proxy.office_xlsx_read_summary = AsyncMock(return_value=summary)
    with patch("app.tools.office_read_tool._proxy", return_value=proxy):
        result = await office_read.ainvoke({"path": "unknown.bin", "kind": "xlsx"})
    return result, proxy


@pytest.mark.asyncio
async def test_office_read_routes_xlsx_by_kind_override():
    # 走临时会话摘要（不再整本 inspect）；小表输出和以前一致：表头一行 + 每格一行
    result, proxy = await _read_xlsx({"maxCells": 200, "sheets": [_xlsx_sheet()]})

    assert result.splitlines() == ["[Excel/XLSX 内容摘要]", "Sheet: Sheet1 (2 行 x 2 列)", "  A1: 姓名"]
    proxy.office_xlsx_read_summary.assert_awaited_once()
    proxy.office_xlsx_inspect.assert_not_called()


@pytest.mark.asyncio
async def test_office_read_xlsx_large_sheet_says_how_much_is_listed():
    cells = [{"ref": f"A{i + 1}", "value": str(i), "formula": None} for i in range(200)]
    cells[1]["formula"] = "SUM(B1:B3)"
    sheet = _xlsx_sheet(rowCount=50000, colCount=3, cells=cells, truncated=True)
    result, _ = await _read_xlsx({"maxCells": 200, "sheets": [sheet]})

    lines = result.splitlines()
    assert lines[1] == "Sheet: Sheet1 (50000 行 x 3 列)"
    # 截断说明紧跟表头，写清总行列数和列出的格数
    assert "50000" in lines[2] and "200" in lines[2] and "read_range" in lines[2]
    assert "  A2: 1 = SUM(B1:B3)" in lines
    assert sum(1 for line in lines if line.startswith("  A")) == 200


@pytest.mark.asyncio
async def test_office_read_xlsx_lists_freeze_merges_and_hidden_sheets():
    frozen = _xlsx_sheet(freezeRows=1, freezeCols=2, merges=["A1:B1", "C3:D4"], mergeCount=7)
    hidden = _xlsx_sheet(sheetId="s2", name="Secret", visibility="hidden", cells=[])
    result, _ = await _read_xlsx({"maxCells": 200, "sheets": [frozen, hidden]})

    assert "前 1 行" in result and "前 2 列" in result
    assert "A1:B1, C3:D4 ..." in result
    assert "7" in result
    assert "Sheet: Secret (2 行 x 2 列) [隐藏]" in result


@pytest.mark.asyncio
async def test_office_read_routes_pptx_by_extension():
    proxy = AsyncMock()
    proxy.office_pptx_inspect = AsyncMock(return_value={"slides": [{"index": 0, "texts": ["第一页标题"]}]})
    with patch("app.tools.office_read_tool._proxy", return_value=proxy):
        result = await office_read.ainvoke({"path": "deck.pptx"})

    assert "第 1 页" in result
    assert "第一页标题" in result
    proxy.office_pptx_inspect.assert_awaited_once()
