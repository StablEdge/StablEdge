"""``issue action=lookup_person``（0.4.7 P7）：最多 10 条、只留三类字段、远端 / 无人值守 / 外部会话 fail-closed。"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.runtime.context import current_thread_id
from app.tools import issue_person, issue_tool
from app.tools.issue_inbox_constants import (
    EXTERNAL_PLATFORM_RULES,
    ISSUE_ACTION_ARGUMENT_INVALID,
    ISSUE_AGENT_INBOX_DENIED,
    PERSON_LOOKUP_MAX,
    PERSON_QUERY_MAX_CHARS,
)


def _raw(index: int) -> dict[str, Any]:
    return {
        "display_name": f" 张三{index} ",
        "department": "研发部",
        "mobile": "13800000000",
        "email": "someone@example.com",
        "actor_ref": {
            "provider_kind": "im",
            "tenant_key": "tenant-1",
            "id_type": "Open_ID",
            "scope_key": "",
            "external_id": f"ou_{index}",
            "phone": "13800000000",
        },
    }


class _Host:
    def __init__(self, people: list[dict[str, Any]] | None = None, error: str = "") -> None:
        self.people = people or []
        self.error = error
        self.calls: list[tuple[str, str, str]] = []

    async def __call__(self, thread_id: str, source: str, query: str) -> dict[str, Any]:
        self.calls.append((thread_id, source, query))
        if self.error:
            raise issue_person.PersonHostError(self.error)
        return {"people": self.people}


def _install(monkeypatch: pytest.MonkeyPatch, host: _Host) -> _Host:
    monkeypatch.setattr(issue_person, "call_person_lookup", host)
    return host


def _invoke(args: dict[str, Any], metadata: dict[str, Any] | None = None) -> dict[str, Any]:
    token = current_thread_id.set("thread-a")
    try:
        tool = issue_tool.create_issue_tool()
        text = asyncio.run(tool.ainvoke({"action": "lookup_person", **args}, config={"metadata": metadata or {}}))
    finally:
        current_thread_id.reset(token)
    return json.loads(text)


def test_results_capped_and_stripped(monkeypatch: pytest.MonkeyPatch) -> None:
    host = _install(monkeypatch, _Host([_raw(index) for index in range(12)]))
    out = _invoke({"source": " some_source ", "query": " 张 "})
    assert host.calls == [("thread-a", "some_source", "张")]
    assert out["ok"] is True and len(out["people"]) == PERSON_LOOKUP_MAX
    first = out["people"][0]
    assert set(first) == {"display_name", "department", "actor_ref"}
    assert first["display_name"] == "张三0"
    assert first["actor_ref"] == {
        "provider_kind": "im",
        "tenant_key": "tenant-1",
        "id_type": "open_id",
        "scope_key": "",
        "external_id": "ou_0",
    }
    text = json.dumps(out, ensure_ascii=False)
    assert "13800000000" not in text and "example.com" not in text


def test_entries_without_name_or_id_are_dropped() -> None:
    blank_name = {**_raw(0), "display_name": " "}
    no_ref = {**_raw(1), "actor_ref": None}
    no_department = {**_raw(2), "department": None}
    people = issue_person.clean_people([blank_name, no_ref, no_department, "junk"])
    assert [person["display_name"] for person in people] == ["张三2"]
    assert "department" not in people[0]
    assert issue_person.clean_people(None) == []


@pytest.mark.parametrize(
    "metadata",
    [
        {"unattended": True},
        {"surface": "remote"},
    ],
)
def test_remote_and_unattended_are_denied_without_host_call(
    monkeypatch: pytest.MonkeyPatch, metadata: dict[str, Any]
) -> None:
    host = _install(monkeypatch, _Host([_raw(0)]))
    out = _invoke({"source": "s", "query": "张"}, metadata)
    assert out == {"ok": False, "error": {"code": ISSUE_AGENT_INBOX_DENIED, "message": out["error"]["message"]}}
    assert host.calls == []


def test_external_session_denied_by_host(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, _Host(error="ISSUE_AGENT_INBOX_DENIED: 外部任务的会话不能查人"))
    out = _invoke({"source": "s", "query": "张"})
    assert out["ok"] is False and out["error"]["code"] == ISSUE_AGENT_INBOX_DENIED


def test_unsupported_source_code_passes_through(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, _Host(error="ISSUE_PERSON_LOOKUP_UNSUPPORTED: 这个来源暂不支持查人"))
    out = _invoke({"source": "s", "query": "张"})
    assert out["error"]["code"] == "ISSUE_PERSON_LOOKUP_UNSUPPORTED"


@pytest.mark.parametrize(
    "args",
    [
        {"source": "", "query": "张"},
        {"source": "s", "query": "  "},
        {"source": "s", "query": "字" * (PERSON_QUERY_MAX_CHARS + 1)},
    ],
)
def test_bad_arguments_refused_locally(monkeypatch: pytest.MonkeyPatch, args: dict[str, Any]) -> None:
    host = _install(monkeypatch, _Host([_raw(0)]))
    out = _invoke(args)
    assert out["error"]["code"] == ISSUE_ACTION_ARGUMENT_INVALID
    assert host.calls == []


def test_description_carries_static_rules_without_vendor_names() -> None:
    description = issue_tool.create_issue_tool().description
    assert EXTERNAL_PLATFORM_RULES in description
    assert "lookup_person" in description and "decide_external" in description
    lowered = description.lower()
    for vendor in ("github", "feishu", "dingtalk", "linear", "gitlab"):
        assert vendor not in lowered, vendor
