"""Q314「接入本对话」卡片：sidecar 侧流程与 plugin_worker 的路由。"""

import json

import pytest

from app.agent.services.unattended_policy import current_unattended
from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools import ask_user_tool, plugin_activation_card
from app.tools.plugin_worker_constants import (
    INPUT_KIND_PLUGIN_ACTIVATION,
    PLUGIN_ACTIVATED,
    PLUGIN_DECLINED,
    PLUGIN_GRANT_OPENED,
)
from app.tools.plugin_worker_tool import _plugin_worker

PLUGIN = "example.background"
NAME = "Background"


def _answer(marker):
    return json.dumps({"answers": [{"question_id": "plugin_activation", "selected": [marker]}]})


def _verdict(status, name=NAME):
    return {"status": status, "plugin": {"plugin_id": PLUGIN, "name": name, "display_name": None}}


async def _run_card(monkeypatch, verdict, answer, thread_id="thread-1", unattended=False):
    """驱动 `request_plugin_activation`：返回（回执, check 请求体, 卡片问题）。"""
    calls = {}

    async def fake_check(self, payload):
        calls["check"] = payload
        if isinstance(verdict, Exception):
            raise verdict
        return verdict

    async def fake_dispatch(question_id, questions, **kwargs):
        calls["questions"] = questions
        return answer

    monkeypatch.setattr("app.tools.plugin_activation_card.RustSecurityProxy.plugin_activation_check", fake_check)
    monkeypatch.setattr(plugin_activation_card, "dispatch_and_wait", fake_dispatch)
    # ContextVar 的 get 是只读属性不能 monkeypatch：真的 set，再在 finally 里 reset。
    unattended_token = current_unattended.set(unattended)
    tokens = set_agent_request_context(thread_id=thread_id, turn_id=None, stream_id="stream-1", plugin_bindings=[])
    try:
        result = await plugin_activation_card.request_plugin_activation(PLUGIN)
    finally:
        reset_agent_request_context(tokens)
        current_unattended.reset(unattended_token)
    return result, calls


@pytest.mark.asyncio
async def test_unattended_and_channel_turns_never_pop_a_card(monkeypatch):
    result, calls = await _run_card(monkeypatch, _verdict("ready"), None, unattended=True)
    assert "不能弹接入卡片" in result and "check" not in calls

    result, calls = await _run_card(monkeypatch, _verdict("ready"), None, thread_id="channel-feishu-abc")
    assert "!p" in result and "check" not in calls


@pytest.mark.asyncio
async def test_check_failure_falls_back_to_manual_message(monkeypatch):
    result, calls = await _run_card(monkeypatch, RuntimeError("down"), None)
    assert "不能弹接入卡片" in result
    assert calls["check"] == {"plugin_id": PLUGIN, "thread_id": "thread-1"}


@pytest.mark.asyncio
async def test_not_activatable_and_mobile_relaxed_do_not_pop_a_card(monkeypatch):
    result, calls = await _run_card(monkeypatch, _verdict("not_activatable"), None)
    assert "无法接入本对话" in result and "questions" not in calls

    result, calls = await _run_card(monkeypatch, _verdict("mobile_relaxed"), None)
    assert "手机放宽档" in result and NAME in result and "questions" not in calls


@pytest.mark.asyncio
async def test_ready_card_and_activated_answer(monkeypatch):
    result, calls = await _run_card(monkeypatch, _verdict("ready"), _answer(PLUGIN_ACTIVATED))
    question = calls["questions"][0]
    assert question["input_kind"] == INPUT_KIND_PLUGIN_ACTIVATION
    assert question["plugin_id"] == PLUGIN and question["plugin_name"] == NAME
    assert question["grant_required"] is False
    assert "从下一条消息开始生效" in question["question"]
    assert "从下一条消息开始生效" in result and "不要重试" in result


@pytest.mark.asyncio
async def test_grant_card_opens_settings_without_activating(monkeypatch):
    result, calls = await _run_card(monkeypatch, _verdict("needs_local_grant"), _answer(PLUGIN_GRANT_OPENED))
    assert calls["questions"][0]["grant_required"] is True
    assert "本电脑模式" in result and "未接入" not in result


@pytest.mark.asyncio
async def test_declined_and_timeout_answers(monkeypatch):
    result, _ = await _run_card(monkeypatch, _verdict("ready"), _answer(PLUGIN_DECLINED))
    assert "暂不接入" in result

    result, _ = await _run_card(monkeypatch, _verdict("ready"), None)
    assert "超时" in result and "不要反复弹卡" in result


def test_activation_card_only_accepts_ack_markers():
    markers = ask_user_tool._ACK_ONLY_MARKERS[INPUT_KIND_PLUGIN_ACTIVATION]
    assert markers == {PLUGIN_ACTIVATED, PLUGIN_DECLINED, PLUGIN_GRANT_OPENED}


@pytest.mark.asyncio
async def test_worker_routes_unbound_plugin_id_to_card(monkeypatch):
    async def fake_activation(plugin_id):
        assert plugin_id == PLUGIN
        return "card-flow"

    monkeypatch.setattr("app.tools.plugin_worker_tool.request_plugin_activation", fake_activation)
    tokens = set_agent_request_context(thread_id="thread-1", turn_id=None, stream_id="stream-1", plugin_bindings=[])
    try:
        result = await _plugin_worker(worker_id="main", service_id=None, method="m", plugin_id=PLUGIN)
    finally:
        reset_agent_request_context(tokens)
    assert result == "card-flow"


@pytest.mark.asyncio
async def test_worker_uses_the_named_binding_and_rejects_mismatch(monkeypatch):
    other = {
        "kind": "activation",
        "instance_id": "activation:example.other",
        "plugin_id": "example.other",
        "plugin_version": "1.0.0",
        "workspace_id": None,
        "snapshot_version": None,
        "skill_name": "plugin.example.other",
    }
    named = dict(other, instance_id=f"activation:{PLUGIN}", plugin_id=PLUGIN, skill_name=f"plugin.{PLUGIN}")
    captured = {}

    async def fake_invoke(self, payload):
        captured.update(payload)
        return {"request_id": "req-named"}

    monkeypatch.setattr("app.tools.plugin_worker_tool.RustSecurityProxy.plugin_worker_invoke", fake_invoke)
    tokens = set_agent_request_context(
        thread_id="thread-1", turn_id=None, stream_id="stream-1", plugin_bindings=[other, named]
    )
    try:
        raw = await _plugin_worker(worker_id="main", service_id=None, method="m", plugin_id=PLUGIN)
        assert json.loads(raw)["request_id"] == "req-named"
        assert captured["caller"]["plugin_id"] == PLUGIN

        mismatch = await _plugin_worker(
            worker_id="main",
            service_id=None,
            method="m",
            plugin_id=PLUGIN,
            instance_id="activation:example.other",
        )
        assert "another plugin" in mismatch
    finally:
        reset_agent_request_context(tokens)
