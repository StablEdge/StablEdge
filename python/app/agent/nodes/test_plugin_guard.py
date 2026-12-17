from __future__ import annotations

import pytest

from app.agent.context.background_compact_constants import UNANCHORED_MESSAGE_KEY
from app.agent.context.compact_cut import is_anchored_model_message
from app.agent.eventbus.engine_bridge import accepts_config
from app.agent.nodes.plugin_guard import (
    PLUGIN_GUARD_BLOCKED,
    PLUGIN_GUARD_PASS,
    PLUGIN_GUARD_RETRY,
    collect_plugin_evidence,
    make_plugin_guard_node,
    plugin_requirement,
    route_after_plugin_guard,
)
from app.agent.runtime.reducers import add_messages
from app.primitives.messages import AIMessage

_BINDING = {
    "instance_id": "instance-1",
    "plugin_id": "stabledge.task-board",
    "plugin_version": "0.1.0",
    "workspace_id": "main",
    "snapshot_version": 1,
    "skill_name": "plugin.stabledge.task-board",
}

_SECOND_BINDING = {
    "instance_id": "instance-2",
    "plugin_id": "stabledge.index-tts",
    "plugin_version": "0.2.0",
    "workspace_id": "studio",
    "snapshot_version": 3,
    "skill_name": "plugin.stabledge.index-tts",
}


def _result(action: str, output: str, instance_id: str | None = None) -> dict:
    tool_input: dict = {"action": action}
    if instance_id is not None:
        tool_input["instance_id"] = instance_id
    return {
        "tool_call_id": f"call-{action}",
        "tool_name": "plugin_workspace",
        "tool_input": tool_input,
        "output": output,
        "success": True,
        "duration_ms": 1,
    }


_CONTEXT_V1 = '{"context":{"version":1,"context_json":"{}","updated_at":1,"size_bytes":2}}'
_CONTEXT_V2 = '{"context":{"version":2,"context_json":"{}","updated_at":2,"size_bytes":2}}'
_APPLIED = '{"accepted":true,"applied":true,"snapshot_version":2}'


def test_evidence_requires_real_applied_action_and_post_action_snapshot() -> None:
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [
            _result("get_context", _CONTEXT_V1),
            _result("invoke_action", _APPLIED),
            _result("get_context", _CONTEXT_V2),
        ],
    }
    evidence = collect_plugin_evidence(state["tool_results"], _BINDING["instance_id"])
    assert evidence["instance-1"].latest_invoke_applied
    assert evidence["instance-1"].has_post_action_context
    assert plugin_requirement(state) is None


def test_turn_without_any_plugin_call_passes_lazily() -> None:
    """惰性门：绑定在场但本轮没碰插件工具——普通文件/命令工作不被劫持。"""
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [
            {
                "tool_call_id": "call-1",
                "tool_name": "file_write",
                "tool_input": {"path": "a.ts"},
                "output": "ok",
                "success": True,
                "duration_ms": 1,
            }
        ],
    }
    assert plugin_requirement(state) is None


def test_invoke_without_any_context_read_asks_for_a_read_now() -> None:
    """写前写后都没读：指引必须是“现在去读”，而不是无法补救的“写前应先读”。"""
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [_result("invoke_action", _APPLIED)],
    }
    requirement = str(plugin_requirement(state))
    assert "get_context" in requirement
    assert "立即" in requirement


def test_write_first_then_verified_snapshot_passes() -> None:
    """2026-09-16 生产：续写上一轮 / 工作区中途重建换 instance 时，本轮首个工具就是
    invoke_action。写已不可撤销；只要最近一次写 applied=true 且写后读到了真实
    snapshot，就不能把 43 个已落地的元素判成“未完成”。"""
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [
            _result("invoke_action", _APPLIED),
            _result("get_context", _CONTEXT_V1),
            _result("invoke_action", _APPLIED),
            _result("get_context", _CONTEXT_V2),
        ],
    }
    assert plugin_requirement(state) is None


def test_retry_after_write_first_is_satisfiable_by_reading_now() -> None:
    """门的重试指引必须可执行：按指引补一次 get_context 后就该放行。"""
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [_result("invoke_action", _APPLIED)],
    }
    assert plugin_requirement(state) is not None
    state["tool_results"].append(_result("get_context", _CONTEXT_V2))
    assert plugin_requirement(state) is None


def test_unapplied_invoke_is_rejected() -> None:
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [
            _result("get_context", _CONTEXT_V1),
            _result("invoke_action", '{"accepted":true,"applied":false}'),
        ],
    }
    assert "applied=true" in str(plugin_requirement(state))


def test_missing_post_action_snapshot_is_rejected() -> None:
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [
            _result("get_context", _CONTEXT_V1),
            _result("invoke_action", _APPLIED),
        ],
    }
    assert "验证可见状态" in str(plugin_requirement(state))


def test_multi_binding_evidence_is_tracked_per_instance() -> None:
    """对第二个实例的写动作不能借用 primary 的证据链。"""
    state = {
        "plugin_bindings": [_BINDING, _SECOND_BINDING],
        "tool_results": [
            _result("get_context", _CONTEXT_V1),
            _result("invoke_action", _APPLIED),
            _result("get_context", _CONTEXT_V2),
            _result("invoke_action", _APPLIED, instance_id="instance-2"),
        ],
    }
    requirement = str(plugin_requirement(state))
    assert "instance-2" in requirement
    assert "get_context" in requirement

    state["tool_results"] = [
        _result("get_context", _CONTEXT_V1),
        _result("invoke_action", _APPLIED),
        _result("get_context", _CONTEXT_V2),
        _result("get_context", _CONTEXT_V1, instance_id="instance-2"),
        _result("invoke_action", _APPLIED, instance_id="instance-2"),
        _result("get_context", _CONTEXT_V2, instance_id="instance-2"),
    ]
    assert plugin_requirement(state) is None


@pytest.mark.asyncio
async def test_guard_retries_then_replaces_unverified_claim() -> None:
    node = make_plugin_guard_node()
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [_result("invoke_action", '{"accepted":true}')],
        "messages": [AIMessage(content="四个任务已经添加成功")],
        "plugin_guard_retry_count": 0,
        "iteration": 1,
        "max_iterations": 20,
    }
    retry = await node(state)
    assert retry["plugin_guard_status"] == PLUGIN_GUARD_RETRY
    assert route_after_plugin_guard(retry) == "agent"

    blocked = await node(
        {
            **state,
            "plugin_guard_retry_count": 2,
        }
    )
    assert blocked["plugin_guard_status"] == PLUGIN_GUARD_BLOCKED
    assert "未完成" in blocked["messages"][-1].content
    assert route_after_plugin_guard(blocked) == "end"


@pytest.mark.asyncio
async def test_rejected_answer_and_blocked_notice_are_not_cut_candidates() -> None:
    """被驳回的回答已被 TOKEN_RETRACT 撤回（或从未外发），未完成提示是合成的：都不能当后台压缩切点。"""
    node = make_plugin_guard_node()
    answer = AIMessage(content="四个任务已经添加成功", id="lc_run--answer")
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [_result("invoke_action", '{"accepted":true}')],
        "messages": [answer],
        "plugin_guard_retry_count": 0,
        "iteration": 1,
        "max_iterations": 20,
    }
    retry = await node(state)
    replaced = retry["messages"][0]
    # 同 id：add_messages 原位替换，内容不变，只多一个标记。
    assert replaced.id == answer.id and replaced.content == answer.content
    assert replaced.additional_kwargs[UNANCHORED_MESSAGE_KEY]
    merged = add_messages([answer], retry["messages"])
    assert len(merged) == 2 and not is_anchored_model_message(merged[0])

    blocked = await node({**state, "plugin_guard_retry_count": 2})
    assert all(not is_anchored_model_message(message) for message in blocked["messages"])


@pytest.mark.asyncio
async def test_tool_call_iterations_are_left_alone() -> None:
    node = make_plugin_guard_node()
    call = AIMessage(content="", id="lc_run--call", tool_calls=[{"name": "x", "args": {}, "id": "c"}])
    retry = await node(
        {
            "plugin_bindings": [_BINDING],
            "tool_results": [_result("invoke_action", '{"accepted":true}')],
            "messages": [call],
            "plugin_guard_retry_count": 0,
            "iteration": 1,
            "max_iterations": 20,
        }
    )
    assert all(message.id != call.id for message in retry["messages"])


@pytest.mark.asyncio
async def test_guard_does_not_repeat_an_action_rejected_by_user() -> None:
    node = make_plugin_guard_node()
    denied = _result(
        "invoke_action",
        "用户 1 分钟内未确认或已取消，系统已自动取消本次 plugin_workspace 工具调用。",
    )
    denied["success"] = False
    result = await node(
        {
            "plugin_bindings": [_BINDING],
            "tool_results": [denied],
            "plugin_guard_retry_count": 0,
            "iteration": 1,
            "max_iterations": 20,
        }
    )
    assert result["plugin_guard_status"] == PLUGIN_GUARD_BLOCKED
    assert "用户未批准" in result["messages"][0].content


def test_guard_node_config_annotation_stays_injectable() -> None:
    """事件总线按参数名 ``config`` 给节点注入 config，参数改名就无声地拿不到。"""
    assert accepts_config(make_plugin_guard_node())


def test_read_only_context_can_pass() -> None:
    state = {
        "plugin_bindings": [_BINDING],
        "tool_results": [_result("get_context", _CONTEXT_V1)],
    }
    assert plugin_requirement(state) is None
    assert route_after_plugin_guard({"plugin_guard_status": PLUGIN_GUARD_PASS}) == "end"
