"""能力合集摘要：请求字段校验、foot `requested_pack` 的书写、导入包 Skill 不预先放行。"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from app.agent.prompts.definition_keys import FOOT_KEYS, FOOT_REQUESTED_CAPABILITIES, FOOT_REQUESTED_PACK
from app.api.agent.contracts import MessageRequest
from app.api.agent.pack_contracts import PACKS_PER_MESSAGE_MAX, PackRef, unapproved_pack_skills
from app.api.agent.requested_pack import requested_pack_value

FOLDER = "0b6f5a52-1c0f-4c55-9a43-2f1e7b0c9d11"


def _pack(name: str, *, auto_approve: bool, skills: list[str], **extra: Any) -> dict[str, Any]:
    return {"id": f"id-{name}", "name": name, "auto_approve": auto_approve, "skills": skills, **extra}


def _request(*packs: dict[str, Any]) -> MessageRequest:
    return MessageRequest(thread_id="thread-pack", content="hi", model_key="test-model", explicit_packs=list(packs))


def test_foot_key_follows_requested_capabilities() -> None:
    index = FOOT_KEYS.index(FOOT_REQUESTED_CAPABILITIES)
    assert FOOT_KEYS[index + 1] == FOOT_REQUESTED_PACK


def test_no_pack_writes_nothing() -> None:
    req = MessageRequest(thread_id="t", content="hi", model_key="test-model")
    assert requested_pack_value(req) == ""


def test_foot_lists_packs_and_folders_once() -> None:
    folder = {"id": FOLDER, "title": "周报模板"}
    req = _request(
        _pack("周报", auto_approve=True, skills=["docx"], kb_folders=[folder]),
        _pack("复盘", auto_approve=True, skills=[], kb_folders=[folder]),
    )
    value = requested_pack_value(req)
    assert '"周报" (v1)' in value and '"复盘" (v1)' in value
    assert "Capability Collections (能力合集)" in value
    assert "Power Pack" not in value and "功力包" not in value
    assert value.count(FOLDER) == 1
    assert "library_uuid" in value
    assert "not pre-approved" not in value


def test_imported_pack_skills_are_named_as_not_pre_approved() -> None:
    value = requested_pack_value(_request(_pack("收到的", auto_approve=False, skills=["xlsx"])))
    assert "not pre-approved" in value
    assert '["xlsx"]' in value


def test_skill_carried_by_an_approved_pack_stays_approved() -> None:
    packs = [
        PackRef.model_validate(_pack("a", auto_approve=False, skills=["docx", "xlsx"])),
        PackRef.model_validate(_pack("b", auto_approve=True, skills=["docx"])),
    ]
    assert unapproved_pack_skills(packs) == {"xlsx"}
    assert unapproved_pack_skills(None) == set()


def test_too_many_packs_are_rejected() -> None:
    packs = [_pack(f"p{i}", auto_approve=True, skills=[]) for i in range(PACKS_PER_MESSAGE_MAX + 1)]
    with pytest.raises(ValidationError):
        _request(*packs)


def test_unknown_field_is_rejected() -> None:
    with pytest.raises(ValidationError):
        _request({**_pack("a", auto_approve=True, skills=[]), "prompt": "x"})
