"""待确定表工具按 question_scope 条件注册：主 Agent eligible 才有，子代理一律没有，常驻不延迟。"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.services.mode_policy import (
    LOW_FREQUENCY_DEFERRED_TOOLS,
    MODE_AGENT,
    MODE_CHAT,
    filter_tools_by_mode,
)
from app.api.agent.contracts import MessageRequest
from app.api.agent.head_contracts import QuestionScope, question_state
from app.primitives.tools import BaseTool, tool
from app.tools.deferred_tools import _visible_tools
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY, QUESTION_TOOL_NAMES
from app.tools.question_scope import filter_question_tools, question_tools_enabled
from app.tools.question_tools import ALL_QUESTION_TOOLS


@tool
def ask_user(question: str) -> str:
    """Ask the user."""
    return question


def _catalog() -> list[BaseTool]:
    return [ask_user, *ALL_QUESTION_TOOLS]


def _names(tools: list[BaseTool]) -> set[str]:
    return {t.name for t in tools}


def _state(scope: dict[str, Any] | None) -> dict[str, bool]:
    payload: dict[str, Any] = {"content": "hi", "thread_id": "thread-1", "model_key": "m"}
    if scope is not None:
        payload["question_scope"] = scope
    return question_state(MessageRequest.model_validate(payload).question_scope)


@pytest.mark.parametrize("reason", ["linked"])
def test_eligible_scopes_register_all_three(reason: str) -> None:
    state = _state({"eligible": True, "reason": reason})
    assert state == {QUESTION_ELIGIBLE_KEY: True}
    assert _names(filter_question_tools(_catalog(), state)) >= QUESTION_TOOL_NAMES


def test_legacy_peer_recipient_reason_is_no_longer_known() -> None:
    """宿主已不再下发 peer_recipient；旧值按 none 记（是否注册只看宿主给的 eligible）。"""
    assert QuestionScope.model_validate({"eligible": False, "reason": "peer_recipient"}).reason == "none"
    assert _state({"eligible": False, "reason": "peer_recipient"}) == {QUESTION_ELIGIBLE_KEY: False}


@pytest.mark.parametrize(
    "scope", [None, {"eligible": False, "reason": "none"}, {"eligible": False, "reason": "linked"}]
)
def test_not_eligible_registers_none(scope: dict[str, Any] | None) -> None:
    state = _state(scope)
    assert state == {QUESTION_ELIGIBLE_KEY: False}
    assert _names(filter_question_tools(_catalog(), state)) == {"ask_user"}


def test_unknown_reason_falls_back_to_none() -> None:
    assert QuestionScope.model_validate({"eligible": True, "reason": "weird"}).reason == "none"


def test_subagent_never_gets_tools() -> None:
    eligible = {QUESTION_ELIGIBLE_KEY: True}
    sub_config = {"metadata": {"subagent_worker_id": "w-1"}}
    assert not question_tools_enabled(eligible, sub_config)
    assert _names(filter_question_tools(_catalog(), eligible, sub_config)) == {"ask_user"}
    sub_state = {**eligible, "subagent_worker_id": "w-1"}
    assert _names(filter_question_tools(_catalog(), sub_state)) == {"ask_user"}


@pytest.mark.parametrize("mode", [MODE_CHAT, MODE_AGENT])
def test_mode_whitelist_keeps_question_tools_when_eligible(mode: str) -> None:
    on = filter_tools_by_mode(filter_question_tools(_catalog(), {QUESTION_ELIGIBLE_KEY: True}), mode)
    off = filter_tools_by_mode(filter_question_tools(_catalog(), {QUESTION_ELIGIBLE_KEY: False}), mode)
    assert _names(on) >= QUESTION_TOOL_NAMES | {"ask_user"}
    assert not _names(off) & QUESTION_TOOL_NAMES


def test_tool_search_catalog_uses_same_filter() -> None:
    on = _visible_tools(_catalog(), {"chat_mode": MODE_CHAT, QUESTION_ELIGIBLE_KEY: True})
    off = _visible_tools(_catalog(), {"chat_mode": MODE_CHAT})
    sub = _visible_tools(_catalog(), {QUESTION_ELIGIBLE_KEY: True, "subagent_worker_id": "w-1"})
    assert _names(on) >= QUESTION_TOOL_NAMES
    assert not _names(off) & QUESTION_TOOL_NAMES
    assert not _names(sub) & QUESTION_TOOL_NAMES


def test_question_tools_are_resident_not_deferred() -> None:
    assert not QUESTION_TOOL_NAMES & LOW_FREQUENCY_DEFERRED_TOOLS
