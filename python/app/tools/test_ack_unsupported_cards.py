"""其余经 ``dispatch_and_wait`` 弹的卡也认 ``frontend_unsupported``：

- 答卡成功（``submit_answer`` 为真，宿主 ``turn.answer`` 回 ``success: true``），不退回拒绝表；
- 工具回 ``{status: frontend_unsupported, message, ...}``，不是「用户拒绝 / 取消」；
- 没有副作用：不重试命令、不应用登录态、不打宿主写接口、不发网络请求。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Coroutine
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.agent.share_context.constants import INPUT_KIND_SHARE_CONFIRM
from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools import (
    ask_user_tool,
    browser_tool,
    issue_dispatch_card,
    issue_ext_context,
    issue_ext_decide,
    issue_inbox_actions,
    plugin_activation_card,
    secret_env_remote,
    secret_env_tool,
    share_tool,
)
from app.tools.ack_unsupported import FRONTEND_UNSUPPORTED, UNSUPPORTED_NOTICE
from app.tools.card_mirror_constants import LOGIN_STATE_QUESTION_ID
from app.tools.issue_dispatch_constants import INPUT_KIND_TASK_DISPATCH_CONFIRM
from app.tools.issue_ext_decide_constants import ACTION_DECIDE_EXTERNAL, MODE_CHECK
from app.tools.issue_inbox_cards import CardArgs
from app.tools.issue_inbox_constants import HOST_ACTION_INBOX_ITEM, INPUT_KIND_TASK_ACTION_CONFIRM
from app.tools.plugin_worker_constants import INPUT_KIND_PLUGIN_ACTIVATION

#: 等卡片弹出最多让出几轮事件循环（替身都不做真 IO）。
SETTLE_ROUNDS = 20
#: 去掉标准说明（它本身写着「并非用户拒绝」）后，结果里不该再出现的字眼。
REFUSAL_WORDS = ("拒绝", "取消")
THREAD = "thread-a"
REMOTE_HOST = "deploy@10.0.0.5:22"
TOKEN_GRANT_ERROR = "Validation error: CICD_TOKEN_GRANT_REQUIRED: 本对话第一次向命令注入代码托管令牌"
REMOTE_GRANT_ERROR = (
    f"SECRET_ENV_REMOTE_HOST_NOT_GRANTED: 第一次把密钥送到这台主机前需要用户确认；profile_id=p-1 host={REMOTE_HOST}"
)
EXT_CHECK = {
    "platform": "some_source",
    "title": "差旅报销",
    "from": "张三",
    "due_at": 1_700_000_000_000,
    "decidable": True,
    "url": "https://approvals.example.com/a1",
    "decided": None,
}


@pytest.fixture
def events(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    captured: list[dict[str, Any]] = []

    async def capture_event(_name: str, payload: dict[str, Any], **_kwargs: Any) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    return captured


@pytest.fixture
def no_network():
    send = AsyncMock(side_effect=AssertionError("unexpected network call"))
    with patch.object(httpx.AsyncClient, "send", send):
        yield send
    send.assert_not_called()


async def _answer_unsupported(events: list[dict[str, Any]], flow: Coroutine[Any, Any, str]) -> str:
    """跑 *flow* 到弹卡，像纯终端客户端那样带标记作答；断言答卡成功，返回工具结果。"""
    task = asyncio.create_task(flow)
    for _ in range(SETTLE_ROUNDS):
        if events or task.done():
            break
        await asyncio.sleep(0)
    if task.done():
        pytest.fail(f"没有弹卡就结束了：{task.result()}")
    assert events, "卡片没有弹出"
    card = events[-1]
    item = {"question_id": card["questions"][0]["id"], "selected": [FRONTEND_UNSUPPORTED], "free_text": ""}
    assert ask_user_tool.submit_answer(card["question_id"], json.dumps({"answers": [item]}))
    return await task


def _unsupported(text: str) -> dict[str, Any]:
    result = json.loads(text)
    assert result["status"] == FRONTEND_UNSUPPORTED
    assert result["message"] == UNSUPPORTED_NOTICE
    rest = text.replace(UNSUPPORTED_NOTICE, "")
    assert not any(word in rest for word in REFUSAL_WORDS)
    return result


class _SecretProxy:
    """替身网关：只有列表接口；记下调用，证明没有任何写入。"""

    def __init__(self, entries: list[dict[str, Any]]) -> None:
        self.entries = entries
        self.calls: list[str] = []

    async def secret_env_list(self) -> list[dict[str, Any]]:
        self.calls.append("secret_env_list")
        return self.entries


def _failing_command(error: str) -> tuple[list[int], Any]:
    """宿主要求先授权的命令：每次调用都报 *error*，记下执行次数。"""
    runs: list[int] = []

    async def call() -> str:
        runs.append(len(runs))
        raise RuntimeError(error)

    return runs, call


@pytest.mark.asyncio
async def test_secret_env_request_is_not_a_refusal(monkeypatch, events, no_network) -> None:
    proxy = _SecretProxy([])
    monkeypatch.setattr(secret_env_tool, "_proxy", lambda: proxy)
    flow = secret_env_tool.secret_env.coroutine(action="request", names=["API_KEY"], description="调模型")
    text = await _answer_unsupported(events, flow)
    result = _unsupported(text)
    assert result["card"] == ask_user_tool.INPUT_KIND_SECRET_ENV and result["names"] == ["API_KEY"]
    assert "用户拒绝录入" not in text
    assert proxy.calls == ["secret_env_list"]


@pytest.mark.asyncio
async def test_secret_env_delete_keeps_the_variable(monkeypatch, events, no_network) -> None:
    proxy = _SecretProxy([{"name": "API_KEY", "available": True}])
    monkeypatch.setattr(secret_env_tool, "_proxy", lambda: proxy)
    flow = secret_env_tool.secret_env.coroutine(action="delete", names=["API_KEY"])
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["card"] == ask_user_tool.INPUT_KIND_SECRET_ENV_DELETE and result["names"] == ["API_KEY"]
    assert proxy.calls == ["secret_env_list"]


@pytest.mark.asyncio
async def test_secret_env_token_grant_does_not_run_the_command(events, no_network) -> None:
    runs, call = _failing_command(TOKEN_GRANT_ERROR)
    flow = secret_env_tool.run_with_token_grant(call, ["GH_TOKEN"])
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["card"] == ask_user_tool.INPUT_KIND_SECRET_ENV_TOKEN_GRANT and result["names"] == ["GH_TOKEN"]
    assert len(runs) == 1


@pytest.mark.asyncio
async def test_secret_env_remote_grant_does_not_run_the_command(events, no_network) -> None:
    runs, call = _failing_command(REMOTE_GRANT_ERROR)
    flow = secret_env_tool.run_with_token_grant(call, ["API_KEY"])
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["card"] == secret_env_remote.INPUT_KIND_SECRET_ENV_REMOTE_GRANT
    assert result["names"] == ["API_KEY"] and result["host"] == REMOTE_HOST
    assert len(runs) == 1


@pytest.mark.asyncio
async def test_browser_login_state_is_not_applied(monkeypatch, events, no_network) -> None:
    proxy = AsyncMock()
    monkeypatch.setattr(browser_tool, "_proxy", lambda: proxy)
    flow = browser_tool._resolve_login_choice({"site": "example.com", "embedded": True})
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["card"] == LOGIN_STATE_QUESTION_ID and result["site"] == "example.com"
    proxy.browser_tool_login_choice.assert_not_called()


@pytest.mark.asyncio
async def test_plugin_activation_is_not_a_decline(monkeypatch, events, no_network) -> None:
    checks: list[dict[str, Any]] = []

    async def fake_check(_self: Any, payload: dict[str, Any]) -> dict[str, Any]:
        checks.append(payload)
        return {"status": "ready", "plugin": {"plugin_id": "example.bg", "name": "Background"}}

    monkeypatch.setattr("app.tools.plugin_activation_card.RustSecurityProxy.plugin_activation_check", fake_check)
    tokens = set_agent_request_context(thread_id=THREAD, turn_id=None, stream_id="stream-1", plugin_bindings=[])
    try:
        text = await _answer_unsupported(events, plugin_activation_card.request_plugin_activation("example.bg"))
    finally:
        reset_agent_request_context(tokens)
    result = _unsupported(text)
    assert result["card"] == INPUT_KIND_PLUGIN_ACTIVATION and result["plugin_id"] == "example.bg"
    assert "暂不接入" not in text
    assert checks == [{"plugin_id": "example.bg", "thread_id": THREAD}]


@pytest.mark.asyncio
async def test_share_sends_nothing(events, no_network) -> None:
    payload = {"recipients": ["张三"], "content_scope": "last_turn"}
    flow = share_tool.share_with_colleague.ainvoke(payload, config={"metadata": {}})
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["ok"] is True and result["card"] == INPUT_KIND_SHARE_CONFIRM


@pytest.mark.asyncio
async def test_issue_dispatch_creates_nothing(events, no_network) -> None:
    fields = {"title": "整理发版清单", "colleagues": [{"name": "李雷"}]}
    flow = issue_dispatch_card.run_dispatch(THREAD, fields, {"metadata": {}})
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["ok"] is True and result["card"] == INPUT_KIND_TASK_DISPATCH_CONFIRM


@pytest.mark.asyncio
async def test_issue_inbox_action_leaves_the_item_pending(monkeypatch, events, no_network) -> None:
    calls: list[dict[str, Any]] = []

    async def fake_inbox(_thread_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        calls.append(dict(payload))
        return {"item": {"source": "colleague_task"}, "card": {"title": "整理发版清单", "from": "陈思远"}}

    monkeypatch.setattr(issue_inbox_actions, "call_inbox", fake_inbox)
    flow = issue_inbox_actions.run_card(THREAD, CardArgs("accept", item_key="colleague_task:s-1"), True)
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["ok"] is True and result["card"] == INPUT_KIND_TASK_ACTION_CONFIRM
    assert [call["action"] for call in calls] == [HOST_ACTION_INBOX_ITEM]


@pytest.mark.asyncio
async def test_external_decision_is_not_executed(monkeypatch, events, no_network) -> None:
    modes: list[str] = []

    async def fake_decide(_thread_id: str, _args: Any, mode: str) -> dict[str, Any]:
        modes.append(mode)
        return EXT_CHECK

    monkeypatch.setattr(issue_ext_decide, "call_decide", fake_decide)
    monkeypatch.setattr(issue_ext_context, "capture", AsyncMock())
    fields = {"intake_id": "in1", "decision": "approve"}
    flow = issue_ext_decide.run_decide_external(THREAD, ACTION_DECIDE_EXTERNAL, fields, {"metadata": {}})
    result = _unsupported(await _answer_unsupported(events, flow))
    assert result["ok"] is True and result["card"] == INPUT_KIND_TASK_ACTION_CONFIRM
    assert modes == [MODE_CHECK]
