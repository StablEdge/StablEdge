"""特殊提问卡的只读镜像：凭据 / 密钥变量 / 登录态 / 转发确认 / 插件接入卡的识别、摘要白名单与结局；普通提问卡不变。"""

from __future__ import annotations

import asyncio
import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.share_context.constants import (
    ARG_CONTENT_SCOPE,
    ARG_NOTE,
    ARG_RECIPIENTS,
    CARD_SHARE_KEY,
    INPUT_KIND_SHARE_CONFIRM,
    SCOPE_MESSAGE,
    SCOPE_SUMMARY,
    SHARE_CANCELLED,
    SHARE_SENT,
)
from app.primitives.config import current_tool_config
from app.runtime.context import current_thread_id, current_turn_id
from app.tools import ask_user_tool, card_mirror_queue
from app.tools.ask_user_tool import (
    CREDENTIAL_DECLINED,
    CREDENTIAL_SAVED,
    INPUT_KIND_SECRET_ENV,
    INPUT_KIND_SECRET_ENV_DELETE,
    INPUT_KIND_SECRET_ENV_TOKEN_GRANT,
    SECRET_ENV_DECLINED,
    SECRET_ENV_DELETED,
    SECRET_ENV_GRANTED,
    SECRET_ENV_SAVED,
)
from app.tools.browser_tool import browser
from app.tools.card_mirror_constants import (
    CARD_KIND_CREDENTIAL,
    CARD_KIND_LOGIN_STATE,
    CARD_KIND_PLUGIN_ACTIVATION,
    CARD_KIND_SECRET_ENV,
    CARD_KIND_SHARE,
    LOGIN_STATE_QUESTION_ID,
    OUTCOME_ANSWERED,
    OUTCOME_APPROVED,
    OUTCOME_REJECTED,
    OUTCOME_SAVED,
    PHASE_OPEN,
    SOURCE_KIND_AGENT_CARD,
    VOID_REASON_CARD_TIMEOUT,
    VOID_REASON_TURN_INTERRUPTED,
)
from app.tools.card_mirror_summary import card_settlement, card_spec
from app.tools.plugin_activation_card import _card_question
from app.tools.plugin_worker_constants import PLUGIN_ACTIVATED, PLUGIN_DECLINED, PLUGIN_GRANT_OPENED
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY
from app.tools.secret_env_remote import INPUT_KIND_SECRET_ENV_REMOTE_GRANT

SCOPE_LABELS = {SCOPE_SUMMARY: "本对话的摘要", SCOPE_MESSAGE: "一句话"}  # 同转发工具（被剥模块，不 import）
SECRET = "TOP-SECRET-VALUE"


@pytest.fixture(autouse=True)
def main_turn():
    thread = current_thread_id.set("thread-a")
    turn = current_turn_id.set("turn-assistant-7")
    config = current_tool_config.set({"metadata": {QUESTION_ELIGIBLE_KEY: True}})
    yield
    current_tool_config.reset(config)
    current_turn_id.reset(turn)
    current_thread_id.reset(thread)


@pytest.fixture
def events(monkeypatch) -> list[dict[str, Any]]:
    captured: list[dict[str, Any]] = []

    async def capture(_name: str, payload: dict[str, Any], **_kwargs) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture)
    return captured


@pytest.fixture
def gateway() -> MagicMock:
    proxy = MagicMock(spec=["question_card_mirror", "question_ask", "question_card_answered"])
    proxy.question_card_mirror = AsyncMock(return_value={"ok": True, "queued": True})
    proxy.question_ask = AsyncMock(return_value={"ok": True, "recorded": True, "id": "tq_1"})
    proxy.question_card_answered = AsyncMock(return_value={"ok": True, "ids": ["tq_1"]})
    with patch("app.tools.question_gateway._proxy", return_value=proxy):
        yield proxy


def _mirrored(gateway: MagicMock) -> list[dict[str, Any]]:
    return [call.args[0] for call in gateway.question_card_mirror.await_args_list]


async def _run(events: list[dict[str, Any]], question: dict[str, Any], selected: list[str] | None) -> str | None:
    """弹一张卡；*selected* 为 ``None`` 时等它超时。"""
    task = asyncio.create_task(ask_user_tool.dispatch_and_wait("card-1", [question]))
    for _ in range(20):
        if events:
            break
        await asyncio.sleep(0)
    if selected is not None:
        answer = {"answers": [{"question_id": question["id"], "selected": selected, "free_text": ""}]}
        assert ask_user_tool.submit_answer("card-1", json.dumps(answer))
    result = await task
    await card_mirror_queue.drain()
    return result


def _secret(kind: str, **extra: Any) -> dict[str, Any]:
    question = {"id": kind, "question": f"录入 {SECRET}？", "options": [], "allow_multiple": False, "input_kind": kind}
    return {**question, **extra}


SHARE = {
    "id": "share-card",
    "question": "转发给同事？",
    "options": [],
    "allow_multiple": False,
    "input_kind": INPUT_KIND_SHARE_CONFIRM,
    CARD_SHARE_KEY: {ARG_RECIPIENTS: ["张三", "李四"], ARG_CONTENT_SCOPE: SCOPE_SUMMARY, ARG_NOTE: SECRET},
}
# 「只发一句话」：那句话就是 note，镜像摘要同样只写范围标签，不带正文。
SHARE_MESSAGE = {
    **SHARE,
    CARD_SHARE_KEY: {ARG_RECIPIENTS: ["张三"], ARG_CONTENT_SCOPE: SCOPE_MESSAGE, ARG_NOTE: SECRET},
}
LOGIN = {
    "id": LOGIN_STATE_QUESTION_ID,
    "question": "用哪份登录态？",
    "options": [{"label": "A"}],
    "allow_multiple": False,
    "site": "example.com",
}
CREDENTIAL = {
    "id": "credential",
    "question": "账号密码",
    "options": [],
    "allow_multiple": False,
    "input_kind": "credential",
    "domain": "example.com",
}
# 插件接入卡用真实的卡片构造（读入模块时也登记了只认确认标记）。
PLUGIN_NAME = "PC 控制"
PLUGIN = _card_question("pc-control", PLUGIN_NAME, False, "thread-a")
PLUGIN_GRANT = _card_question("pc-control", PLUGIN_NAME, True, "thread-a")

CASES = [
    (CREDENTIAL, [CREDENTIAL_SAVED], CARD_KIND_CREDENTIAL, "example.com", OUTCOME_SAVED),
    (CREDENTIAL, [CREDENTIAL_DECLINED], CARD_KIND_CREDENTIAL, "example.com", OUTCOME_REJECTED),
    (
        _secret(INPUT_KIND_SECRET_ENV, names=["API_KEY", "TOKEN"]),
        [SECRET_ENV_SAVED],
        CARD_KIND_SECRET_ENV,
        "API_KEY, TOKEN",
        OUTCOME_SAVED,
    ),
    (
        _secret(INPUT_KIND_SECRET_ENV_DELETE, names=["API_KEY"]),
        [SECRET_ENV_DELETED],
        CARD_KIND_SECRET_ENV,
        "API_KEY",
        OUTCOME_APPROVED,
    ),
    (
        _secret(INPUT_KIND_SECRET_ENV_TOKEN_GRANT, names=["GITLAB"]),
        [SECRET_ENV_GRANTED],
        CARD_KIND_SECRET_ENV,
        "GITLAB",
        OUTCOME_APPROVED,
    ),
    (
        _secret(INPUT_KIND_SECRET_ENV_REMOTE_GRANT, names=["API_KEY"], profile_id="p1", host="build.example"),
        [SECRET_ENV_DECLINED],
        CARD_KIND_SECRET_ENV,
        "API_KEY · build.example",
        OUTCOME_REJECTED,
    ),
    (SHARE, [SHARE_SENT], CARD_KIND_SHARE, f"张三、李四 · {SCOPE_LABELS[SCOPE_SUMMARY]}", OUTCOME_APPROVED),
    (SHARE, [SHARE_CANCELLED], CARD_KIND_SHARE, f"张三、李四 · {SCOPE_LABELS[SCOPE_SUMMARY]}", OUTCOME_REJECTED),
    (SHARE_MESSAGE, [SHARE_SENT], CARD_KIND_SHARE, f"张三 · {SCOPE_LABELS[SCOPE_MESSAGE]}", OUTCOME_APPROVED),
    (LOGIN, ["A"], CARD_KIND_LOGIN_STATE, "example.com", OUTCOME_ANSWERED),
    (PLUGIN, [PLUGIN_ACTIVATED], CARD_KIND_PLUGIN_ACTIVATION, PLUGIN_NAME, OUTCOME_APPROVED),
    (PLUGIN_GRANT, [PLUGIN_GRANT_OPENED], CARD_KIND_PLUGIN_ACTIVATION, PLUGIN_NAME, OUTCOME_ANSWERED),
    (PLUGIN, [PLUGIN_DECLINED], CARD_KIND_PLUGIN_ACTIVATION, PLUGIN_NAME, OUTCOME_REJECTED),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("question", "selected", "card_kind", "summary", "outcome"), CASES)
async def test_special_cards_are_mirrored_with_their_outcome(
    events, gateway, question, selected, card_kind, summary, outcome
) -> None:
    result = await _run(events, question, selected)
    assert result is not None and len(events) == 1
    opened, settled = _mirrored(gateway)
    assert opened["phase"] == PHASE_OPEN and opened["card_id"] == "card-1"
    assert opened["card_kind"] == card_kind and opened["source_kind"] == SOURCE_KIND_AGENT_CARD
    assert opened["title"] == str(question.get("input_kind") or LOGIN_STATE_QUESTION_ID)
    assert opened["summary"] == summary and opened["from_thread_id"] == "thread-a"
    assert settled["outcome"] == outcome
    snapshots = json.dumps(_mirrored(gateway), ensure_ascii=False)
    assert SECRET not in snapshots and "账号密码" not in snapshots, "不带卡片正文、备注与作答内容"
    gateway.question_ask.assert_not_awaited()


def test_plugin_activation_card_without_known_marker_is_rejected() -> None:
    """接入卡：接入 → approved，去设置授权 → answered，其余作答一律 rejected；摘要只取插件名。"""
    spec = card_spec([PLUGIN])
    assert spec is not None and spec.card_kind == CARD_KIND_PLUGIN_ACTIVATION
    assert spec.summary == PLUGIN_NAME and "pc-control" not in spec.summary
    assert card_settlement(spec, "不是 JSON") == (OUTCOME_REJECTED, None)
    assert card_settlement(spec, json.dumps({"answers": []})) == (OUTCOME_REJECTED, None)
    assert card_settlement(spec, None) == (None, VOID_REASON_CARD_TIMEOUT)


@pytest.mark.asyncio
async def test_timed_out_card_is_voided(events, gateway, monkeypatch) -> None:
    monkeypatch.setattr(ask_user_tool, "ANSWER_TIMEOUT_SECONDS", 0.01)
    assert await _run(events, LOGIN, None) is None
    assert _mirrored(gateway)[-1]["void_reason"] == VOID_REASON_CARD_TIMEOUT


@pytest.mark.asyncio
async def test_cancelled_card_is_voided_and_cancellation_propagates(events, gateway) -> None:
    task = asyncio.create_task(ask_user_tool.dispatch_and_wait("card-1", [CREDENTIAL]))
    for _ in range(20):
        if events:
            break
        await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await card_mirror_queue.drain()
    assert _mirrored(gateway)[-1]["void_reason"] == VOID_REASON_TURN_INTERRUPTED
    assert ask_user_tool.pending_questions("thread-a") == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "question",
    [
        {"id": "q1", "question": "发版吗？", "options": [{"label": "发"}], "allow_multiple": False},
        {"id": LOGIN_STATE_QUESTION_ID, "question": "模型自拟的同名问题", "options": [], "allow_multiple": False},
    ],
)
async def test_plain_cards_get_no_card_mirror(events, gateway, question) -> None:
    assert await _run(events, question, ["发"]) is not None
    gateway.question_card_mirror.assert_not_awaited()


@pytest.mark.asyncio
async def test_ask_user_text_card_keeps_its_question_mirror(events, gateway) -> None:
    """普通 ask_user 照旧走 question_ask / card_answered，不另记卡片镜像。"""
    task = asyncio.create_task(
        ask_user_tool.ask_user.coroutine(
            question="发版吗？", options=[{"label": "发"}], config={"metadata": {QUESTION_ELIGIBLE_KEY: True}}
        )
    )
    for _ in range(20):
        if events:
            break
        await asyncio.sleep(0)
    answer = {"answers": [{"question_id": "q1", "selected": ["发"], "free_text": ""}]}
    assert ask_user_tool.submit_answer(events[0]["question_id"], json.dumps(answer))
    assert "发" in await task
    await card_mirror_queue.drain()
    gateway.question_ask.assert_awaited_once()
    gateway.question_card_answered.assert_awaited_once()
    gateway.question_card_mirror.assert_not_awaited()


@pytest.mark.asyncio
async def test_not_eligible_turn_mirrors_nothing(events, gateway) -> None:
    token = current_tool_config.set({"metadata": {}})
    try:
        await _run(events, CREDENTIAL, [CREDENTIAL_SAVED])
    finally:
        current_tool_config.reset(token)
    gateway.question_card_mirror.assert_not_awaited()


@pytest.mark.asyncio
async def test_login_question_carries_its_site_for_the_mirror() -> None:
    prompt = {"site": "example.com", "embedded": True}
    with (
        patch("app.tools.browser_tool._tid", return_value="t1"),
        patch("app.tools.browser_tool._proxy") as proxy_factory,
        patch("app.tools.browser_tool.dispatch_and_wait", AsyncMock(return_value=None)) as ask,
    ):
        proxy_factory.return_value.browser_tool_open = AsyncMock(return_value={"message": "ok", "login_choice": prompt})
        await browser.ainvoke({"action": "open", "url": "https://example.com"})
    question = ask.await_args.args[1][0]
    assert question["id"] == LOGIN_STATE_QUESTION_ID and question["site"] == "example.com"
