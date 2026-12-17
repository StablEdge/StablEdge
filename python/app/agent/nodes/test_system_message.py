"""系统生成的消息（方案 §11 第四期）：没有 body、正文在 foot、head 只写变化；不分段时退回带标记的纯文本。"""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.agent import context_fork as cf
from app.agent.nodes import harness
from app.agent.nodes.background_inbox import make_background_inbox_node
from app.agent.nodes.critic import make_review_node
from app.agent.nodes.harness import make_start_node
from app.agent.nodes.plugin_guard import make_plugin_guard_node
from app.agent.nodes.system_message import (
    FOOT_FORK,
    FOOT_HARNESS,
    FOOT_PLUGIN_GUARD,
    LEGACY_LABELS,
    legacy_system_text,
    system_message,
)
from app.agent.nodes.test_harness_nodes import _FakeEngine, _harness_state
from app.agent.prompts.definition import (
    DEFINITION_PROTOCOL,
    FOOT_TAG,
    HEAD_VALUES_STATE_KEY,
    SEEN_STATE_KEY,
    value_fingerprint,
)
from app.agent.prompts.harness_messages import plan_progress_value
from app.agent.test_context_fork import _frozen
from app.primitives.messages import AIMessage
from app.tools import delegate_background as bg
from app.tools.delegate_constants import SUBAGENT_CAPABILITY_READONLY

_BODY = "<definition-body>"
_PLAN = {
    "plan_id": "p1",
    "title": "做报表",
    "goal": "产出报表",
    "todos": [
        {
            "id": "todo-1",
            "content": "生成报表",
            "status": "pending",
            "acceptance_criteria": ["有 output.xlsx", "能打开"],
        },
        {"id": "todo-2", "content": "校验数据", "status": "pending"},
        {"id": "todo-3", "content": "交付报表", "status": "pending"},
    ],
}


def _segmented(**overrides) -> dict:
    return _harness_state(**{SEEN_STATE_KEY: {}, **overrides})


def test_head_only_carries_what_the_model_has_not_seen() -> None:
    first, update = system_message({SEEN_STATE_KEY: {}}, FOOT_HARNESS, "照做", head={"task": "说明书"})
    assert (
        first.content
        == "<definition-head>\ntask: 说明书\n</definition-head>\n<definition-foot>\nharness: 照做\n</definition-foot>"
    )
    assert update == {
        SEEN_STATE_KEY: {"task": value_fingerprint("说明书")},
        HEAD_VALUES_STATE_KEY: {"task": "说明书"},
    }

    again, unchanged = system_message(update, FOOT_HARNESS, "再照做", head={"task": "说明书"})
    assert again.content == "<definition-foot>\nharness: 再照做\n</definition-foot>"
    assert unchanged == {}


def test_head_values_remember_current_values_for_reissue() -> None:
    """已发过的值也记下（压缩后补发用），空值移除，快照键与 mode 不记。"""
    state = {
        SEEN_STATE_KEY: {"task": value_fingerprint("说明书")},
        HEAD_VALUES_STATE_KEY: {"scope": "范围", "todos": "旧进度"},
    }
    _, update = system_message(state, FOOT_HARNESS, "照做", head={"task": "说明书", "todos": "", "plugins": "p"})
    assert update[HEAD_VALUES_STATE_KEY] == {"scope": "范围", "task": "说明书"}


def test_outside_the_definition_pipeline_the_message_is_labelled_plain_text() -> None:
    message, update = system_message({}, FOOT_HARNESS, "照做", head={"task": "说明书", "todos": ""})
    assert message.content == f"说明书\n\n{LEGACY_LABELS[FOOT_HARNESS]} 照做"
    assert update == {}


def test_legacy_text_keeps_head_order_and_skips_cleared_values() -> None:
    head = {"task": "说明书", "todos": None, "scope": "  ", "skills": "技能提示"}
    assert legacy_system_text(FOOT_HARNESS, "照做", head) == f"说明书\n\n技能提示\n\n{LEGACY_LABELS[FOOT_HARNESS]} 照做"
    assert legacy_system_text(FOOT_FORK, "指令") == "指令"


@pytest.mark.asyncio
async def test_start_node_sends_brief_and_progress_in_head_and_requirements_in_foot() -> None:
    async def _fake_generate_plan(*args, **kwargs):
        return {**_PLAN, "todos": [dict(todo) for todo in _PLAN["todos"]]}

    with patch.object(harness, "generate_plan", _fake_generate_plan):
        update = await make_start_node(engine=None)(_segmented(plan_todos=[], task_brief=""))

    [pointer] = update["messages"]
    assert _BODY not in pointer.content
    assert "\ntask:\n  # 做报表\n" in pointer.content
    assert f"\ntodos: {plan_progress_value(update['plan_todos'], 0)}\n" in pointer.content
    assert "<definition-foot>\nharness:\n  Start todo 1/3" in pointer.content
    assert "Acceptance criteria: 有 output.xlsx; 能打开\n" in pointer.content
    assert set(update[SEEN_STATE_KEY]) == {"task", "todos"}


@pytest.mark.asyncio
async def test_review_pass_resends_progress_but_not_the_unchanged_brief() -> None:
    seen = {"task": value_fingerprint("# 任务说明书")}
    update = await make_review_node(_FakeEngine('{"verdict": "pass", "reason": "ok", "feedback": ""}'))(
        _segmented(**{SEEN_STATE_KEY: seen})
    )
    [pointer] = update["messages"]
    assert "task:" not in pointer.content
    assert "\ntodos: <todos(2/2):校验数据>\n" in pointer.content
    assert update[SEEN_STATE_KEY]["task"] == seen["task"]


@pytest.mark.asyncio
async def test_review_failure_is_a_foot_only_system_message() -> None:
    update = await make_review_node(_FakeEngine('{"verdict": "fail", "reason": "缺少产物", "feedback": "先建文件"}'))(
        _segmented()
    )
    [rework] = update["messages"]
    assert rework.content == (
        "<definition-foot>\nharness:\n  Review failed (todo 1/2): 缺少产物\n  Required fixes: 先建文件\n</definition-foot>"
    )


@pytest.mark.asyncio
async def test_plugin_guard_retry_and_background_results_go_to_their_foot_keys() -> None:
    bindings = [{"instance_id": "inst-1"}]
    invoke = {"tool_name": "plugin_workspace", "tool_input": {"action": "invoke_action"}, "output": "{}"}
    guard = await make_plugin_guard_node()(
        {
            SEEN_STATE_KEY: {},
            "plugin_bindings": bindings,
            "tool_results": [invoke],
            "messages": [AIMessage(content="好了")],
        }
    )
    assert guard["messages"][0].content.startswith("<definition-foot>\nplugin_guard:\n  当前回答不能提交")

    finished = [{"name": "researcher", "title": "查价", "status": bg.STATUS_DONE, "answer": "9 元", "worker_id": "w1"}]
    with (
        patch.object(bg, "take_finished", lambda _thread: finished),
        patch("app.agent.nodes.background_inbox.current_thread_id") as thread,
    ):
        thread.get.return_value = "t-1"
        inbox = await make_background_inbox_node()({SEEN_STATE_KEY: {}})
    content = inbox["messages"][0].content
    assert content.startswith("<definition-foot>\nsubagent_results:\n") and _BODY not in content
    assert "9 元" in content


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("parent_system", "segmented"),
    [(f"SYSTEM\n{DEFINITION_PROTOCOL}", True), ("SYSTEM", False)],
    ids=["declared", "legacy"],
)
async def test_fork_plugin_guard_retry_follows_the_parent_system_format(parent_system: str, segmented: bool) -> None:
    """分叉子图没有 seen；父 system 写了分段说明时重试指引与分叉指令同形写进 foot。"""
    state = {
        "plugin_bindings": [{"instance_id": "inst-1"}],
        "tool_results": [{"tool_name": "plugin_workspace", "tool_input": {"action": "invoke_action"}, "output": "{}"}],
        "messages": [AIMessage(content="好了")],
    }
    cf.activate("fork-guard", _frozen("call-a", system_content=parent_system))
    try:
        guard = await make_plugin_guard_node()(state, {"metadata": {cf.CONTEXT_FORK_METADATA_KEY: "fork-guard"}})
    finally:
        cf.deactivate("fork-guard")
    content = guard["messages"][0].content
    if segmented:
        assert content.startswith(f"<{FOOT_TAG}>\n{FOOT_PLUGIN_GUARD}:\n  当前回答不能提交")
    else:
        assert content.startswith(f"{LEGACY_LABELS[FOOT_PLUGIN_GUARD]} 当前回答不能提交")
    assert SEEN_STATE_KEY not in guard


@pytest.mark.asyncio
async def test_plugin_guard_falls_back_to_plain_text_when_the_fork_is_gone() -> None:
    state = {
        "plugin_bindings": [{"instance_id": "inst-1"}],
        "tool_results": [{"tool_name": "plugin_workspace", "tool_input": {"action": "invoke_action"}, "output": "{}"}],
        "messages": [AIMessage(content="好了")],
    }
    guard = await make_plugin_guard_node()(state, {"metadata": {cf.CONTEXT_FORK_METADATA_KEY: "fork-expired"}})
    assert guard["messages"][0].content.startswith(LEGACY_LABELS[FOOT_PLUGIN_GUARD])


def test_fork_directive_follows_the_parent_system_format() -> None:
    segmented = cf.fork_initial_messages(
        _frozen("call-a", system_content=f"SYSTEM\n{DEFINITION_PROTOCOL}"), "看方案 A", SUBAGENT_CAPABILITY_READONLY
    )[-1].content
    assert segmented.startswith("<definition-foot>\nfork:\n  <context_fork>")
    assert segmented.endswith("看方案 A\n</definition-foot>")

    legacy = cf.fork_initial_messages(_frozen("call-a"), "看方案 A", SUBAGENT_CAPABILITY_READONLY)[-1].content
    assert legacy.startswith("<context_fork>") and "definition-foot" not in legacy
