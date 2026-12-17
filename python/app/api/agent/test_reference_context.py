"""head references 键与无 head 链路都带上插件包裹说明：排在 Office 选区之后，没有可写说明时不变。"""

from __future__ import annotations

from app.api.agent.contracts import CodeReferenceItem, MessageRequest, OfficeReferenceItem, PluginChipItem
from app.api.agent.legacy_user_content import _legacy_user_content
from app.api.agent.message_builder import format_code_references
from app.api.agent.office_references import OFFICE_REFERENCES_FIELD, format_office_references
from app.api.agent.plugin_chip_references import PLUGIN_CHIP_HEADER, PLUGIN_CHIPS_FIELD, format_plugin_chip_references
from app.api.agent.reference_context import CODE_REFERENCES_FIELD, references_head, references_value, refs_head_ctx

_NOTE = "包裹说明：按模板写"
_USER = "帮我看看这个包裹"
_WITH_TEXT = {"plugin_id": "demo.plugin", "chip_id": "a", "label": "甲", "ref": "r-a", "text": _NOTE}
_ONLY_REF = {"plugin_id": "demo.plugin", "chip_id": "b", "label": "乙", "ref": "r-b"}
_BARE = {"plugin_id": "demo.plugin", "chip_id": "c", "label": "丙"}
_FENCED = {"plugin_id": "demo.plugin", "chip_id": "d", "label": "丁", "text": "x ``` y"}
_OFFICE = {"kind": "docx", "path": "a.docx", "label": "L1", "text": "office-selected"}


def _chips(*wires: dict[str, str]) -> list[PluginChipItem]:
    return [PluginChipItem.model_validate(wire) for wire in wires]


def _request(**fields: object) -> MessageRequest:
    return MessageRequest.model_validate({"thread_id": "t", "content": _USER, "model_key": "m", **fields})


def _code() -> list[CodeReferenceItem]:
    return [CodeReferenceItem(path="a.ts", start_line=1, end_line=2, text="const a = 1;")]


def test_references_value_appends_plugin_block_after_office() -> None:
    office = [OfficeReferenceItem.model_validate(_OFFICE)]
    chips = _chips(_WITH_TEXT)
    combined = references_value(_code(), office_refs=office, plugin_chips=chips)
    expected = (
        f"{format_code_references(_code())}\n\n{format_office_references(office)}\n\n"
        f"{format_plugin_chip_references(chips)}"
    )
    assert combined == expected
    assert references_value(None, plugin_chips=chips) == format_plugin_chip_references(chips)


def test_chips_without_text_or_ref_leave_references_unchanged() -> None:
    code = _code()
    assert references_value(code, plugin_chips=_chips(_BARE)) == references_value(code)
    assert references_value(None, plugin_chips=_chips(_BARE)) == ""


def test_head_provider_reads_plugin_chips_from_ctx() -> None:
    req = _request(plugin_chips=[_WITH_TEXT, _ONLY_REF, _BARE, _FENCED])
    ctx = refs_head_ctx(req)
    assert set(ctx) == {CODE_REFERENCES_FIELD, OFFICE_REFERENCES_FIELD, PLUGIN_CHIPS_FIELD}
    value = references_head(ctx)
    assert value.count(PLUGIN_CHIP_HEADER) == 1
    assert _NOTE in value
    assert "ref: r-b" in value
    assert "chipId: c" not in value
    assert "````\nx ``` y\n````" in value
    # 旧调用方不带包裹键时照常工作。
    assert references_head({CODE_REFERENCES_FIELD: None}) == ""


def test_legacy_pipeline_prepends_plugin_block_after_office_block() -> None:
    req = _request(
        code_references=[ref.model_dump() for ref in _code()],
        office_references=[_OFFICE],
        plugin_chips=[_WITH_TEXT],
    )
    content = _legacy_user_content(req, None, [], "")
    code_at = content.index("const a = 1;")
    office_at = content.index("office-selected")
    chip_at = content.index(_NOTE)
    assert code_at < office_at < chip_at < content.index(_USER)


def test_legacy_pipeline_without_usable_chips_is_unchanged() -> None:
    plain = _legacy_user_content(_request(), None, [], "")
    assert _legacy_user_content(_request(plugin_chips=[_BARE]), None, [], "") == plain
