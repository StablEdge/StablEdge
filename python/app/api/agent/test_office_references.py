"""Office 选区引用：请求体接收、渲染形状与上限、head references 键与无 head 链路都带上选中的文字。"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.api.agent.contracts import CodeReferenceItem, MessageRequest, OfficeReferenceItem
from app.api.agent.definition_message import references_value as reexported_references_value
from app.api.agent.definition_message import refs_head_ctx as reexported_refs_head_ctx
from app.api.agent.legacy_user_content import _legacy_user_content
from app.api.agent.message_builder import format_code_references
from app.api.agent.office_references import (
    OFFICE_REF_FOOTER,
    OFFICE_REF_HEADER,
    OFFICE_REF_LOCATOR_OMITTED,
    OFFICE_REF_LOCATOR_PREFIX,
    OFFICE_REF_MAX_ITEMS,
    OFFICE_REF_MAX_LOCATOR_CHARS,
    OFFICE_REF_MAX_TEXT_CHARS,
    OFFICE_REF_TRUNCATED_MARK,
    OFFICE_REFERENCES_FIELD,
    format_office_references,
    prepend_office_references,
)
from app.api.agent.plugin_chip_references import PLUGIN_CHIPS_FIELD
from app.api.agent.reference_context import references_head, references_value, refs_head_ctx

DESKTOP_ROOT = Path(__file__).resolve().parents[4]
SEND_REFERENCE_WIRE = DESKTOP_ROOT / "src" / "stores" / "chatActions" / "sendReferenceWire.ts"
HOST_REQUEST = DESKTOP_ROOT / "src-tauri" / "src" / "commands" / "agent" / "request.rs"
_WIRE_MAP = re.compile(
    r"office_references: officeReferences\?\.length\s*\?\s*officeReferences\.map\(\(r\) => \(\{(.*?)\}\)\)",
    re.S,
)

_SELECTED = "第二季度营收同比增长 12%"
# 前端 sendReferenceWire 发出的 wire shape（含 Rust 原样转发的全部键）。
_WIRE_DOCX = {
    "kind": "docx",
    "path": "docs/周报.docx",
    "name": "周报.docx",
    "label": "L3-L7",
    "locator": {"kind": "docx", "startBlock": 3, "endBlock": 7, "startBlockId": "b3", "endBlockId": "b7"},
    "text": _SELECTED,
    "truncated": False,
}


def _office(**overrides: object) -> OfficeReferenceItem:
    data: dict[str, object] = dict(_WIRE_DOCX)
    data.update(overrides)
    return OfficeReferenceItem.model_validate(data)


def _code() -> list[CodeReferenceItem]:
    return [CodeReferenceItem(path="a.ts", start_line=1, end_line=2, text="const a = 1;")]


def _request(**fields: object) -> MessageRequest:
    return MessageRequest.model_validate({"thread_id": "t", "content": "我选的是什么？", "model_key": "m", **fields})


def test_message_request_accepts_frontend_wire_shape() -> None:
    xlsx = {
        "kind": "xlsx",
        "path": "D:/data/表.xlsx",
        "name": "表.xlsx",
        "label": "Sheet1 A1:B3",
        "locator": {"kind": "xlsx", "sheetId": "1", "sheetName": "Sheet1", "mode": "range"},
        "text": "a\tb",
        "truncated": True,
    }
    req = _request(office_references=[_WIRE_DOCX, xlsx])
    refs = req.office_references or []
    assert [ref.kind for ref in refs] == ["docx", "xlsx"]
    assert refs[0].text == _SELECTED
    assert refs[0].locator["startBlock"] == 3
    assert refs[1].truncated is True


def test_message_request_defaults_and_lenient_missing_fields() -> None:
    assert _request().office_references is None
    ref = OfficeReferenceItem.model_validate({"path": "a.pptx"})
    assert (ref.kind, ref.label, ref.text, ref.locator, ref.truncated) == ("", "", "", {}, False)


def test_empty_refs_render_blank_and_prepend_is_noop() -> None:
    assert format_office_references(None) == ""
    assert format_office_references([]) == ""
    assert prepend_office_references("hello", None) == "hello"


def test_block_carries_app_path_label_and_selected_text() -> None:
    block = format_office_references([_office()])
    assert block.startswith(OFFICE_REF_HEADER)
    assert block.endswith(OFFICE_REF_FOOTER)
    assert "Word file: docs/周报.docx (L3-L7)" in block
    assert f"```\n{_SELECTED}\n```" in block
    assert OFFICE_REF_TRUNCATED_MARK not in block


def test_each_kind_names_its_app_and_unknown_kind_shows_raw() -> None:
    block = format_office_references([_office(kind="xlsx"), _office(kind="pptx"), _office(kind="odt")])
    for name in ("Excel file:", "PowerPoint file:", "odt file:"):
        assert name in block


def test_truncated_flag_from_frontend_is_marked() -> None:
    assert f"(L3-L7){OFFICE_REF_TRUNCATED_MARK}" in format_office_references([_office(truncated=True)])


def test_text_over_cap_is_cut_and_marked() -> None:
    block = format_office_references([_office(text="字" * (OFFICE_REF_MAX_TEXT_CHARS + 5))])
    assert "字" * OFFICE_REF_MAX_TEXT_CHARS in block
    assert "字" * (OFFICE_REF_MAX_TEXT_CHARS + 1) not in block
    assert OFFICE_REF_TRUNCATED_MARK in block


def test_items_over_cap_are_counted_not_rendered() -> None:
    refs = [_office(text=f"item-{index}") for index in range(OFFICE_REF_MAX_ITEMS + 2)]
    block = format_office_references(refs)
    assert f"item-{OFFICE_REF_MAX_ITEMS - 1}" in block
    assert f"item-{OFFICE_REF_MAX_ITEMS}" not in block
    assert "2 more Office references omitted" in block


def test_pptx_object_ids_in_locator_reach_the_block() -> None:
    # 前端 PPT 对象级引用在 locator 里加的 shapeIds：模型不声明它也不能丢。
    locator = {"kind": "pptx", "slideIndex": 2, "shapeIds": ["4", "7"]}
    req = _request(office_references=[{**_WIRE_DOCX, "kind": "pptx", "label": "第 3 页", "locator": locator}])
    refs = req.office_references or []
    assert refs[0].locator["shapeIds"] == ["4", "7"]
    block = format_office_references(refs)
    assert f'{OFFICE_REF_LOCATOR_PREFIX}{{"kind":"pptx","slideIndex":2,"shapeIds":["4","7"]}}' in block
    # 位置行在文件行之后、文字之前。
    assert block.index("PowerPoint file:") < block.index(OFFICE_REF_LOCATOR_PREFIX) < block.index(_SELECTED)


def test_empty_locator_writes_no_line_and_oversized_locator_is_omitted() -> None:
    assert OFFICE_REF_LOCATOR_PREFIX not in format_office_references([_office(locator={})])
    huge = {"kind": "pptx", "shapeIds": ["x" * OFFICE_REF_MAX_LOCATOR_CHARS]}
    block = format_office_references([_office(locator=huge)])
    assert OFFICE_REF_LOCATOR_OMITTED in block
    assert "x" * OFFICE_REF_MAX_LOCATOR_CHARS not in block


def test_backticks_in_selection_do_not_close_the_fence() -> None:
    block = format_office_references([_office(text="before ``` after")])
    assert "````\nbefore ``` after\n````" in block


def test_references_value_unchanged_without_office_and_office_goes_last() -> None:
    code = _code()
    assert references_value(code) == format_code_references(code)
    assert references_value(None, office_refs=[_office()]) == format_office_references([_office()])
    combined = references_value(code, office_refs=[_office()])
    assert combined == f"{format_code_references(code)}\n\n{format_office_references([_office()])}"


def test_head_provider_reads_both_reference_kinds_from_ctx() -> None:
    req = _request(code_references=[ref.model_dump() for ref in _code()], office_references=[_WIRE_DOCX])
    ctx = refs_head_ctx(req)
    assert set(ctx) == {"code_references", OFFICE_REFERENCES_FIELD, PLUGIN_CHIPS_FIELD}
    value = references_head(ctx)
    assert "const a = 1;" in value
    assert _SELECTED in value
    # 旧调用方不带 office 键时照常工作。
    assert references_head({"code_references": None}) == ""


def test_definition_message_reexports_keep_old_import_path() -> None:
    assert reexported_references_value is references_value
    assert reexported_refs_head_ctx is refs_head_ctx


def _source(path: Path) -> str:
    if not path.is_file():
        pytest.skip(f"源码不在：{path}")
    return path.read_text(encoding="utf-8")


def test_frontend_wire_keys_and_host_field_match_the_model() -> None:
    # 没有 codegen 的手写对齐：前端发出的每个键 sidecar 都要接得住，宿主字段名与请求体一致。
    wire = _WIRE_MAP.search(_source(SEND_REFERENCE_WIRE))
    assert wire, "sendReferenceWire.ts 里的 office_references 映射改形了，同步更新本测试"
    keys = re.findall(r"^\s*([a-z_]+):", wire.group(1), re.M)
    assert keys and set(keys) <= set(OfficeReferenceItem.model_fields)
    assert f"pub {OFFICE_REFERENCES_FIELD}:" in _source(HOST_REQUEST)
    assert OFFICE_REFERENCES_FIELD in MessageRequest.model_fields


def test_legacy_pipeline_prepends_office_block_after_code_block() -> None:
    req = _request(code_references=[ref.model_dump() for ref in _code()], office_references=[_WIRE_DOCX])
    content = _legacy_user_content(req, None, [], "")
    code_at = content.index("const a = 1;")
    office_at = content.index(_SELECTED)
    assert code_at < office_at < content.index("我选的是什么？")
