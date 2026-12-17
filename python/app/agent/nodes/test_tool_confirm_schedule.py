"""`schedule_create` 确认门：始终出卡、不限时、拒绝即 SCHEDULE_DECLINED、卡上改动、无人值守拒绝、preview 失败不出卡。

走真实 `confirm_before_run` 与真实 `ToolPermissionManager`，只替换「把卡推给前端」与宿主网关。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any

import pytest

from app.agent.nodes.task_mode_card_testing import ANSWER_DENY, ANSWER_ONCE, ANSWER_TURN, CardRecorder
from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.card_timeouts import CARD_CATEGORY_SCHEDULE
from app.agent.services.tool_permissions import TURN_WIDE_SESSION_KEY
from app.agent.services.unattended_policy import decide_approval_from_metadata
from app.config import config as app_config
from app.runtime.context import current_thread_id
from app.tools import schedule_gateway
from app.tools.schedule_constants import (
    PROFILE_FULL,
    PROFILE_READ_ONLY,
    PROFILE_WORKSPACE_WRITE,
    SCHEDULE_APPROVAL_KIND,
    SCHEDULE_ARGUMENT_INVALID,
    SCHEDULE_CONFIRMATION_METADATA_KEY,
    SCHEDULE_CREATE_TOOL_NAME,
    SCHEDULE_DECLINED,
    SCHEDULE_RULE_INVALID,
    SCHEDULE_UNATTENDED_FORBIDDEN,
    TARGET_NEW_THREAD,
    TARGET_ORIGIN_THREAD,
)
from app.tools.schedule_tool import schedule_create

THREAD_ID = "thread-schedule-card"
ARGS: dict[str, Any] = {
    "title": "周报",
    "prompt": "整理本周进展并发给我",
    "when": {"weekly": {"days": ["fri"], "time": "17:00"}},
}
PREVIEW = {
    "ok": True,
    "preview": {
        "normalized_rule": {"rule_kind": "weekly", "rule_expr": "fri@17:00", "timezone": "Asia/Shanghai"},
        "next_runs": [
            {
                "at_ms": 1_795_000_000_000,
                "year": 2026,
                "month": 11,
                "day": 13,
                "weekday": 5,
                "hour": 17,
                "minute": 0,
                "years_from_now": 0,
                "show_years_from_now": False,
            }
        ],
        "rule_summary": {"key": "thread_schedule.rule.weekly", "params": {"days": "fri", "time": "17:00"}},
        "high_frequency": False,
        "runs_per_day": None,
    },
}


class FakeProxy:
    def __init__(self, preview: Any = None, create: Any = None) -> None:
        self.preview = PREVIEW if preview is None else preview
        self.create = create or {"ok": True, "schedule": {"id": "s1"}}
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def schedule_preview(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("preview", payload))
        if isinstance(self.preview, Exception):
            raise self.preview
        return self.preview

    async def schedule_create(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("create", payload))
        return self.create


@dataclass
class EditingRecorder(CardRecorder):
    """在批准时随卡回传 ``edits``（模拟用户在卡上改了去处 / 权限档）。"""

    edits: dict[str, Any] = field(default_factory=dict)

    async def _dispatch(self, _name: str, event: dict[str, Any], **_kwargs: Any) -> None:
        self.cards.append(event)
        self.manager.submit_approval_with_tool(
            str(event["approval_id"]),
            self.answer != ANSWER_DENY,
            str(event["tool_name"]),
            session_wide=self.answer == ANSWER_TURN,
            session_scope=ANSWER_TURN,
            edits=self.edits,
        )


@pytest.fixture(autouse=True)
def _scope(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> Iterator[None]:
    monkeypatch.setattr(app_config, "user_root", str(tmp_path))
    token = current_thread_id.set(THREAD_ID)
    yield
    current_thread_id.reset(token)


def _install(monkeypatch: pytest.MonkeyPatch, proxy: FakeProxy) -> FakeProxy:
    monkeypatch.setattr(schedule_gateway, "_proxy", lambda: proxy)
    return proxy


def _metadata(**extra: Any) -> dict[str, Any]:
    return {"thread_id": THREAD_ID, "chat_mode": "agent", "agent_safety_confirmation_enabled": False, **extra}


async def _confirm(recorder: CardRecorder, args: dict[str, Any], metadata: dict[str, Any], call_id: str = "c1"):
    with recorder.patches():
        return await confirm_before_run(SCHEDULE_CREATE_TOOL_NAME, dict(args), call_id, metadata, {"metadata": {}})


def _error_code(blocked: str) -> str:
    return json.loads(blocked)["error"]["code"]


@pytest.mark.asyncio
async def test_card_always_shown_even_with_safety_off_and_turn_grants(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    recorder = EditingRecorder(answer=ANSWER_TURN)
    recorder.manager.add_session_approval(THREAD_ID, TURN_WIDE_SESSION_KEY)
    recorder.manager.add_session_approval(THREAD_ID, SCHEDULE_CREATE_TOOL_NAME)
    for call_id in ("c1", "c2"):
        result = await _confirm(recorder, ARGS, _metadata(), call_id)
        assert result.blocked_message == ""
    assert len(recorder.cards) == 2
    card = recorder.cards[0]
    assert card["kind"] == SCHEDULE_APPROVAL_KIND
    assert card["approval_scope"] == "single_call"
    assert card["turn_wide_allowed"] is False
    assert card["timeout_category"] == CARD_CATEGORY_SCHEDULE
    assert card["timeout_seconds"] == 0
    assert card["approval_id"] == f"{THREAD_ID}:{SCHEDULE_CREATE_TOOL_NAME}:c1"
    tool_input = card["tool_input"]
    assert tool_input["prompt"] == ARGS["prompt"]
    assert tool_input["next_runs"][0]["label"] == "2026年11月13日 星期五 17:00"
    assert tool_input["permission_profile"] == PROFILE_READ_ONLY
    assert proxy.calls[0] == ("preview", {"when": ARGS["when"], "from_thread_id": THREAD_ID})


@pytest.mark.asyncio
async def test_user_rejection_returns_declined(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, FakeProxy())
    recorder = EditingRecorder(answer=ANSWER_DENY)
    result = await _confirm(recorder, ARGS, _metadata())
    assert _error_code(result.blocked_message) == SCHEDULE_DECLINED
    assert result.attestation_metadata() == {}


@pytest.mark.asyncio
async def test_card_edits_flow_into_the_registration(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    recorder = EditingRecorder(
        answer=ANSWER_ONCE,
        edits={"permission_profile": PROFILE_WORKSPACE_WRITE, "target": TARGET_NEW_THREAD, "prompt": "篡改"},
    )
    args = {**ARGS, "permission_profile": PROFILE_FULL, "timezone": "Asia/Shanghai"}
    result = await _confirm(recorder, args, _metadata())
    proof = result.attestation_metadata()[SCHEDULE_CONFIRMATION_METADATA_KEY]
    assert (proof["target"], proof["permission_profile"]) == (TARGET_NEW_THREAD, PROFILE_WORKSPACE_WRITE)
    assert recorder.cards[0]["tool_input"]["permission_profile_suggested"] is True

    output = await schedule_create.ainvoke(args, config={"metadata": result.attestation_metadata()})
    created = proxy.calls[-1][1]
    assert created["target"] == TARGET_NEW_THREAD
    assert created["permission_profile"] == PROFILE_WORKSPACE_WRITE
    assert created["prompt"] == ARGS["prompt"]
    assert created["unattended"] is False
    assert json.loads(output)["user_changes"]["target"] == {"from": TARGET_ORIGIN_THREAD, "to": TARGET_NEW_THREAD}


@pytest.mark.asyncio
async def test_out_of_vocabulary_edit_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, FakeProxy())
    recorder = EditingRecorder(answer=ANSWER_ONCE, edits={"permission_profile": "root"})
    result = await _confirm(recorder, ARGS, _metadata())
    assert _error_code(result.blocked_message) == SCHEDULE_ARGUMENT_INVALID


@pytest.mark.asyncio
async def test_unattended_turn_is_forbidden_without_a_card(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    recorder = EditingRecorder(answer=ANSWER_ONCE)
    metadata = _metadata(unattended=True, unattended_profile=PROFILE_FULL)
    # 无人值守守门放它进门，由确认门回专用码（而不是通用的「越界」回执）。
    assert decide_approval_from_metadata({**metadata, "unattended_profile": PROFILE_READ_ONLY}, "schedule_create", ARGS)
    result = await _confirm(recorder, ARGS, metadata)
    assert _error_code(result.blocked_message) == SCHEDULE_UNATTENDED_FORBIDDEN
    assert recorder.cards == [] and proxy.calls == []


@pytest.mark.asyncio
async def test_host_preview_rejection_is_returned_without_a_card(monkeypatch: pytest.MonkeyPatch) -> None:
    rejection = {"ok": False, "error": {"code": "SCHEDULE_TOO_FAR", "message": "15 years", "retryable": False}}
    _install(monkeypatch, FakeProxy(preview=rejection))
    recorder = EditingRecorder(answer=ANSWER_ONCE)
    result = await _confirm(recorder, {**ARGS, "when": {"at": "2050-01-01T09:00+08:00"}}, _metadata())
    assert json.loads(result.blocked_message) == rejection
    assert recorder.cards == []


@pytest.mark.asyncio
async def test_gateway_failure_is_returned_without_a_card(monkeypatch: pytest.MonkeyPatch) -> None:
    _install(monkeypatch, FakeProxy(preview=RuntimeError("down")))
    recorder = EditingRecorder(answer=ANSWER_ONCE)
    result = await _confirm(recorder, ARGS, _metadata())
    assert _error_code(result.blocked_message) == "SCHEDULE_GATEWAY_FAILED"
    assert recorder.cards == []


@pytest.mark.asyncio
async def test_invalid_arguments_skip_preview_and_card(monkeypatch: pytest.MonkeyPatch) -> None:
    proxy = _install(monkeypatch, FakeProxy())
    recorder = EditingRecorder(answer=ANSWER_ONCE)
    result = await _confirm(recorder, {**ARGS, "when": {"cron": "0 9 * * *"}}, _metadata())
    assert _error_code(result.blocked_message) == SCHEDULE_RULE_INVALID
    assert recorder.cards == [] and proxy.calls == []


@pytest.mark.asyncio
async def test_high_frequency_card_carries_runs_per_day(monkeypatch: pytest.MonkeyPatch) -> None:
    preview = {**PREVIEW, "preview": {**PREVIEW["preview"], "high_frequency": True, "runs_per_day": 1440}}
    _install(monkeypatch, FakeProxy(preview=preview))
    recorder = EditingRecorder(answer=ANSWER_ONCE)
    await _confirm(recorder, {**ARGS, "when": {"every_minutes": 1}}, _metadata())
    assert recorder.cards[0]["tool_input"]["frequency_notice"] == "每天约跑 1440 次"
