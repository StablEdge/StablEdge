from __future__ import annotations

import json
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.office_xlsx.constants import ROUTE_XLSX_SAVE, XLSX_ERROR_PREFIX, XLSX_SAVE_TIMEOUT_SECONDS
from app.runtime.context import current_thread_id
from app.security_proxy.office import OfficeMixin
from app.tools.office_tool import office
from app.tools.office_xlsx_tool import validate_xlsx_change_set

_PROXY_TARGET = "app.tools.office_xlsx_tool._proxy"
_THREAD_ID = "thread-xlsx"
_ACTION_NAME = "更新汇总表"
_OPS = [
    {"kind": "xlsx_set_cell_value", "sheet_id": "1", "cell": "B2", "value": "42"},
    {"kind": "xlsx_set_cell_formula", "sheet_id": "汇总", "cell": "C5", "formula": "=SUM(C1:C4)"},
    {"kind": "xlsx_add_sheet", "name": "新表"},
    {"kind": "xlsx_delete_sheet", "sheet_id": "2"},
]


async def _apply(change_set: dict, proxy: AsyncMock) -> str:
    token = current_thread_id.set(_THREAD_ID)
    try:
        with patch(_PROXY_TARGET, return_value=proxy):
            return await office.ainvoke(
                {
                    "action": "apply_changes",
                    "path": "book.xlsx",
                    "kind": "xlsx",
                    "action_name": _ACTION_NAME,
                    "change_set": change_set,
                }
            )
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_office_dispatches_xlsx_change_set_with_thread_and_action() -> None:
    proxy = AsyncMock()
    proxy.office_xlsx_apply = AsyncMock(return_value={"path": "book.xlsx", "saved": True})

    result = await _apply({"ops": _OPS}, proxy)

    assert json.loads(result)["saved"] is True
    proxy.office_xlsx_apply.assert_awaited_once_with(
        "book.xlsx",
        {"doc_kind": "xlsx", "ops": _OPS},
        thread_id=_THREAD_ID,
        action_name=_ACTION_NAME,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change_set",
    [
        {"doc_kind": "xlsx", "ops": []},
        {"doc_kind": "xlsx"},
        {"doc_kind": "xlsx", "ops": [{"kind": "pptx_set_text"}]},
        {"doc_kind": "xlsx", "ops": ["not-an-object"]},
        {"doc_kind": "docx", "ops": _OPS[:1]},
    ],
)
async def test_office_rejects_invalid_xlsx_change_set_without_calling_host(change_set: dict) -> None:
    proxy = AsyncMock()

    result = await _apply(change_set, proxy)

    assert result.startswith(XLSX_ERROR_PREFIX)
    proxy.office_xlsx_apply.assert_not_called()


@pytest.mark.asyncio
async def test_office_surfaces_host_error_code_when_sheet_missing() -> None:
    proxy = AsyncMock()
    proxy.office_xlsx_apply = AsyncMock(
        side_effect=RuntimeError("Validation error: [OFFICE_SHEET_NOT_FOUND] ops[0]: sheet not found: 不存在")
    )

    result = await _apply({"doc_kind": "xlsx", "ops": _OPS[:1]}, proxy)

    assert result.startswith(XLSX_ERROR_PREFIX)
    assert "OFFICE_SHEET_NOT_FOUND" in result


@pytest.mark.asyncio
async def test_office_create_blank_still_rejects_xlsx() -> None:
    with pytest.raises(ValidationError):
        await office.ainvoke({"action": "create_blank", "path": "book.xlsx", "kind": "xlsx", "action_name": "新建"})


def test_validate_xlsx_change_set_accepts_range_values_and_tool_documents_it() -> None:
    op = {"kind": "xlsx_set_range_values", "sheet_id": "1", "range": "A1:B1", "values": [["1", "=A1*2"]]}

    assert validate_xlsx_change_set({"ops": [op]})["ops"] == [op]
    assert "xlsx_set_range_values{sheet_id,range,values}" in office.description


def test_validate_xlsx_change_set_fills_doc_kind_without_mutating_input() -> None:
    original = {"ops": _OPS[:1]}

    normalized = validate_xlsx_change_set(original)

    assert normalized == {"doc_kind": "xlsx", "ops": _OPS[:1]}
    assert "doc_kind" not in original


@pytest.mark.asyncio
async def test_proxy_posts_agent_payload_to_xlsx_save_route() -> None:
    mixin = OfficeMixin()
    post = AsyncMock(return_value={"saved": True})
    mixin._post_json = post  # type: ignore[attr-defined]

    await mixin.office_xlsx_apply(
        "book.xlsx", {"doc_kind": "xlsx", "ops": _OPS[:1]}, thread_id=_THREAD_ID, action_name=_ACTION_NAME
    )

    post.assert_awaited_once_with(
        ROUTE_XLSX_SAVE,
        {
            "path": "book.xlsx",
            "data_url": None,
            "change_set": {"doc_kind": "xlsx", "ops": _OPS[:1]},
            "thread_id": _THREAD_ID,
            "action_name": _ACTION_NAME,
        },
        XLSX_SAVE_TIMEOUT_SECONDS,
    )
