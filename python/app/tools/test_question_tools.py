"""question_ask / question_list / question_resolve：身份取自运行时、参数边界、错误码透传、执行守门。"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.runtime.context import current_thread_id, current_turn_id
from app.tools.question_constants import (
    QUESTION_BODY_INVALID,
    QUESTION_ELIGIBLE_KEY,
    QUESTION_GATEWAY_FAILED,
    QUESTION_NOT_PERMITTED,
    QUESTION_OPTIONS_MAX,
    QUESTION_SUBAGENT_FORBIDDEN,
    QUESTION_TEXT_MAX_CHARS,
)
from app.tools.question_tools import question_ask, question_list, question_resolve

ELIGIBLE = {"metadata": {QUESTION_ELIGIBLE_KEY: True}}
# 与宿主 `security_proxy/question.py` 的真实响应同形（A 路 a8d9018c）。
ASKED = {"ok": True, "recorded": True, "id": "tq_1", "no": 3, "master_thread_id": "thread-m"}


@pytest.fixture
def main_turn():
    thread = current_thread_id.set("thread-a")
    turn = current_turn_id.set("turn-assistant-7")
    yield
    current_turn_id.reset(turn)
    current_thread_id.reset(thread)


def _proxy(**methods: Any) -> MagicMock:
    proxy = MagicMock(spec=[*methods])
    for name, value in methods.items():
        setattr(proxy, name, value)
    return proxy


def _patched(proxy: MagicMock):
    return patch("app.tools.question_gateway._proxy", return_value=proxy)


def _code(result: str) -> str:
    return json.loads(result)["error"]["code"]


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_ask_fills_identity_from_runtime_and_returns_number() -> None:
    ask = AsyncMock(return_value=ASKED)
    with _patched(_proxy(question_ask=ask)):
        result = await question_ask.ainvoke(
            {"title": " 发版吗？ ", "body": "背景", "options": [" 发 ", "不发"]}, config=ELIGIBLE
        )
    assert json.loads(result) == ASKED
    ask.assert_awaited_once_with(
        {
            "title": "发版吗？",
            "body": "背景",
            "options": ["发", "不发"],
            "from_thread_id": "thread-a",
            "turn_id": "turn-assistant-7",
        }
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_model_supplied_identity_is_ignored() -> None:
    ask = AsyncMock(return_value=ASKED)
    resolve = AsyncMock(return_value={"ok": True})
    with _patched(_proxy(question_ask=ask, question_resolve=resolve)):
        await question_ask.ainvoke(
            {"title": "t", "body": "", "from_thread_id": "thread-evil", "turn_id": "turn-evil"}, config=ELIGIBLE
        )
        await question_resolve.ainvoke({"id": "tq_1", "reason": "r", "from_thread_id": "thread-evil"}, config=ELIGIBLE)
    sent = ask.await_args.args[0]
    assert sent["from_thread_id"] == "thread-a" and sent["turn_id"] == "turn-assistant-7"
    assert resolve.await_args.args[0] == {"id": "tq_1", "reason": "r", "from_thread_id": "thread-a"}


def test_schema_has_no_identity_or_config_fields() -> None:
    for tool in (question_ask, question_list, question_resolve):
        fields = set(tool.tool_call_schema.model_json_schema()["properties"])
        assert not fields & {"from_thread_id", "turn_id", "config", "via_card_id"}
    assert "does not wait" in question_ask.description and "new message" in question_ask.description


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_ask_argument_bounds() -> None:
    ask = AsyncMock(return_value=ASKED)
    with _patched(_proxy(question_ask=ask)):
        cases = [
            {"title": "  ", "body": ""},
            {"title": "x" * (QUESTION_TEXT_MAX_CHARS + 1), "body": ""},
            {"title": "t", "body": "b" * (QUESTION_TEXT_MAX_CHARS + 1)},
            {"title": "t", "body": "", "options": [str(i) for i in range(QUESTION_OPTIONS_MAX + 1)]},
            {"title": "t", "body": "", "options": ["a", " "]},
            {"title": "t", "body": "", "options": ["a", "a "]},
        ]
        for case in cases:
            assert _code(await question_ask.ainvoke(case, config=ELIGIBLE)) == QUESTION_BODY_INVALID, case
        edge = {"title": "x" * QUESTION_TEXT_MAX_CHARS, "body": "", "options": [str(i) for i in range(8)]}
        assert json.loads(await question_ask.ainvoke(edge, config=ELIGIBLE))["ok"] is True
        no_options = await question_ask.ainvoke({"title": "t", "body": "", "options": []}, config=ELIGIBLE)
    assert json.loads(no_options)["ok"] is True
    assert "options" not in ask.await_args.args[0]
    assert ask.await_count == 2


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_host_errors_pass_through_and_gateway_failures_are_coded() -> None:
    limited = {"ok": False, "error": {"code": "QUESTION_PENDING_LIMIT", "message": "full", "retryable": False}}
    with _patched(_proxy(question_ask=AsyncMock(return_value=limited))):
        assert json.loads(await question_ask.ainvoke({"title": "t", "body": ""}, config=ELIGIBLE)) == limited
    with _patched(_proxy(question_ask=AsyncMock(side_effect=RuntimeError("down")))):
        assert _code(await question_ask.ainvoke({"title": "t", "body": ""}, config=ELIGIBLE)) == QUESTION_GATEWAY_FAILED
    with _patched(_proxy()):  # 宿主那一路还没合进来：proxy 上没有这个方法
        assert _code(await question_list.ainvoke({}, config=ELIGIBLE)) == QUESTION_GATEWAY_FAILED


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_list_defaults_to_open_and_wraps_items() -> None:
    items = [{"id": "tq_1", "no": 1, "title": "t", "status": "open", "source_thread_id": "thread-a"}]
    listing = AsyncMock(return_value={"ok": True, "master_thread_id": "thread-m", "questions": items})
    with _patched(_proxy(question_list=listing)):
        result = json.loads(await question_list.ainvoke({}, config=ELIGIBLE))
        await question_list.ainvoke({"status": "all"}, config=ELIGIBLE)
    assert result == {"ok": True, "master_thread_id": "thread-m", "questions": items}
    assert listing.await_args_list[0].args[0] == {"status": "open", "from_thread_id": "thread-a"}
    assert listing.await_args_list[1].args[0]["status"] == "all"
    with pytest.raises(Exception):  # noqa: B017 -- 枚举外的取值在 schema 校验就被拒
        await question_list.ainvoke({"status": "void"}, config=ELIGIBLE)


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_resolve_requires_id_and_reason() -> None:
    resolve = AsyncMock(return_value={"ok": True, "id": "q", "no": 1, "status": "void"})
    with _patched(_proxy(question_resolve=resolve)):
        assert (
            _code(await question_resolve.ainvoke({"id": " ", "reason": "r"}, config=ELIGIBLE)) == QUESTION_BODY_INVALID
        )
        assert (
            _code(await question_resolve.ainvoke({"id": "q", "reason": " "}, config=ELIGIBLE)) == QUESTION_BODY_INVALID
        )
        long_reason = {"id": "q", "reason": "r" * (QUESTION_TEXT_MAX_CHARS + 1)}
        assert _code(await question_resolve.ainvoke(long_reason, config=ELIGIBLE)) == QUESTION_BODY_INVALID
        ok = json.loads(await question_resolve.ainvoke({"id": " q ", "reason": " done "}, config=ELIGIBLE))
    assert ok == {"ok": True, "id": "q", "no": 1, "status": "void"}
    resolve.assert_awaited_once_with({"id": "q", "reason": "done", "from_thread_id": "thread-a"})


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_turn")
async def test_execution_gate_rejects_subagents_and_ineligible_turns() -> None:
    ask = AsyncMock(return_value=ASKED)
    sub = {"metadata": {QUESTION_ELIGIBLE_KEY: True, "subagent_worker_id": "w1"}}
    with _patched(_proxy(question_ask=ask)):
        assert _code(await question_ask.ainvoke({"title": "t", "body": ""}, config=sub)) == QUESTION_SUBAGENT_FORBIDDEN
        assert _code(await question_ask.ainvoke({"title": "t", "body": ""})) == QUESTION_NOT_PERMITTED
        assert _code(await question_list.ainvoke({}, config={"metadata": {}})) == QUESTION_NOT_PERMITTED
    ask.assert_not_awaited()


@pytest.mark.asyncio
async def test_unknown_current_thread_is_rejected() -> None:
    token = current_thread_id.set(None)
    try:
        assert _code(await question_list.ainvoke({}, config=ELIGIBLE)) == QUESTION_NOT_PERMITTED
    finally:
        current_thread_id.reset(token)
