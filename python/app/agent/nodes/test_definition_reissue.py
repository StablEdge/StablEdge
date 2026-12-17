"""压缩丢掉 head 之后按新周期重置 seen 并立即补发（方案 §5.1 第 236 行、§5.2、第 530 行）。"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.context.background_compact_constants import COMPACT_PAYLOAD_COMPACTION_ID
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX, CompactResult
from app.agent.llm_retry import LLMRetryExhausted
from app.agent.nodes import agent_node as agent_node_module
from app.agent.nodes import agent_node_support as support_module
from app.agent.nodes.agent_node import make_agent_node
from app.agent.nodes.agent_node_background_compact import BackgroundStage
from app.agent.nodes.definition_reissue import (
    CONTEXT_RESET_TEXT,
    ReissuedHead,
    reissue_head_after_compact,
    turn_head_values,
)
from app.agent.nodes.system_message import FOOT_HARNESS, system_message
from app.agent.prompts import PromptBuilder
from app.agent.prompts.definition import (
    HEAD_TAG,
    HEAD_VALUES_STATE_KEY,
    SEEN_STATE_KEY,
    SNAPSHOT_HEAD_KEYS,
    value_fingerprint,
)
from app.api.agent.contracts import HistoryItem
from app.api.agent.definition_message import history_seen
from app.primitives.messages import AIMessage, HumanMessage, RemoveMessage, SystemMessage, ToolMessage
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy

PLUGINS = "插件 A 已绑定"
PREFERENCES = "回答用中文"
TASK = "修复登录 bug 的任务说明书"
SCOPE = "文件访问范围：完全访问。默认工作目录：D:\\proj"
INSTRUCTIONS = "本轮涉及的路径适用以下项目指令：子目录规则"
TODOS = "<todos(2/3):改接口>"
SUMMARY = SUMMARY_HANDOFF_PREFIX + "继续修复登录 bug"
SUBAGENTS = "子代理目录：researcher"
BINDING = {
    "kind": "activation",
    "instance_id": "a:p",
    "plugin_id": "p",
    "plugin_version": "1",
    "skill_name": "plugin.p",
}
NEW_BASELINE = {
    "preferences": value_fingerprint(PREFERENCES),
    "subagents": None,
    "plugins": value_fingerprint(PLUGINS),
    "mode_profile": {"chat_mode": "agent", "harness": False},
}


def _cycle(baseline: dict[str, Any] | None = None, anchor: str = "") -> dict[str, Any]:
    return {"cycle_id": "c-new", "anchor": anchor, "snapshot": "快照段", "baseline": dict(baseline or NEW_BASELINE)}


def _old_seen() -> dict[str, str]:
    """压缩前模型看到的值：轮初 head 发过 task、scope 等，周期内还补发过一次旧的 plugins。"""
    return {
        "task": value_fingerprint(TASK),
        "scope": value_fingerprint(SCOPE),
        "instructions": value_fingerprint(INSTRUCTIONS),
        "todos": value_fingerprint(TODOS),
        "plugins": value_fingerprint("旧插件"),
        "mode": value_fingerprint("旧模式说明"),
    }


def _state(**extra: Any) -> dict[str, Any]:
    return {
        SEEN_STATE_KEY: _old_seen(),
        HEAD_VALUES_STATE_KEY: {"scope": SCOPE, "instructions": INSTRUCTIONS, "todos": TODOS},
        "context_cycle": _cycle(),
        **extra,
    }


def _compacted() -> list:
    return [
        HumanMessage(content=SUMMARY),
        HumanMessage(content="技能附件"),
    ]


def _expected_seen(*keys_values: tuple[str, str]) -> dict[str, str]:
    seen = {key: fp for key, fp in NEW_BASELINE.items() if key in SNAPSHOT_HEAD_KEYS and isinstance(fp, str)}
    seen.update({key: value_fingerprint(value) for key, value in keys_values})
    return seen


def _head_keys(text: str) -> set[str]:
    head = text.split(f"<{HEAD_TAG}>\n", 1)[1].split(f"\n</{HEAD_TAG}>", 1)[0]
    return {line.split(":", 1)[0] for line in head.splitlines() if line and not line.startswith(" ")}


def test_turn_head_values_drop_snapshot_mode_and_untracked_keys() -> None:
    values = {"time": "t", "scope": SCOPE, "plugins": PLUGINS, "mode": "m", "references": "r", "focus": ""}
    assert turn_head_values(values) == {"scope": SCOPE}


@pytest.mark.asyncio
async def test_summary_is_followed_by_full_head_and_seen_restarts_from_baseline() -> None:
    state = _state(harness=True, task_brief=TASK, plan_todos=[{"content": "改接口", "status": "in_progress"}])

    messages, update, record = await reissue_head_after_compact(state, _compacted())

    # 方案甲：补发一律接在末尾（附件之后），前端按同一规则重建。
    assert [m.content for m in messages[:2]] == [SUMMARY, "技能附件"]
    reissued = messages[2]
    assert isinstance(reissued, HumanMessage) and len(messages) == 3
    text = str(reissued.content)
    assert isinstance(record, ReissuedHead) and record.text == text
    assert _head_keys(text) == {"scope", "instructions", "todos", "task"}
    for value in (TASK, SCOPE, INSTRUCTIONS):
        assert value in text
    assert "<definition-body>" not in text and CONTEXT_RESET_TEXT in text
    todos = "<todos(1/1):改接口>"
    assert update[SEEN_STATE_KEY] == _expected_seen(
        ("scope", SCOPE), ("instructions", INSTRUCTIONS), ("todos", todos), ("task", TASK)
    )
    # 持久化的 state 是整体重置：下一轮叠加历史（前面还有带旧值的尾部）得到的正是补发后的 seen。
    tail = HistoryItem(type="human", role="user", content="旧", definition_state={"v": 1, "keys": _old_seen()})
    again = HistoryItem(type="human", role="user", content=text, definition_state=record.state)
    assert history_seen([tail, again], NEW_BASELINE) == update[SEEN_STATE_KEY]
    assert not set(record.state["keys"]) & set(SNAPSHOT_HEAD_KEYS)


@pytest.mark.asyncio
async def test_snapshot_keys_and_mode_are_not_repeated_in_the_head() -> None:
    state = _state()
    state[HEAD_VALUES_STATE_KEY] = {**state[HEAD_VALUES_STATE_KEY], "plugins": PLUGINS, "mode": "当前模式"}

    messages, update, _ = await reissue_head_after_compact(state, _compacted())

    keys = _head_keys(str(messages[2].content))
    assert not keys & {*SNAPSHOT_HEAD_KEYS, "mode"}
    assert update[SEEN_STATE_KEY]["plugins"] == NEW_BASELINE["plugins"]
    assert "mode" not in update[SEEN_STATE_KEY]


@pytest.mark.asyncio
async def test_conservative_reduction_appends_after_kept_history() -> None:
    kept = [
        HumanMessage(content=SUMMARY),
        HumanMessage(content="<definition-head>\nscope: 旧值\n</definition-head>"),
        AIMessage(content="", tool_calls=[{"id": "c1", "name": "read", "args": {}}]),
        ToolMessage(content="结果", tool_call_id="c1"),
    ]

    messages, update, _ = await reissue_head_after_compact(_state(), kept)

    assert messages[:4] == kept
    assert SCOPE in str(messages[4].content)
    assert update[SEEN_STATE_KEY]["scope"] == value_fingerprint(SCOPE)
    assert "task" not in update[SEEN_STATE_KEY]


@pytest.mark.asyncio
async def test_task_written_by_a_system_message_is_reissued_without_harness_state() -> None:
    """非 harness 状态（没有 task_brief/plan_todos）下，压缩前某条系统消息写过的 task 照样补发。"""
    pointer_state = {SEEN_STATE_KEY: {}, HEAD_VALUES_STATE_KEY: {"scope": SCOPE, "instructions": INSTRUCTIONS}}
    _, remembered = system_message(pointer_state, FOOT_HARNESS, "开始", head={"task": TASK, "todos": TODOS})
    state = _state(harness=False)
    state[HEAD_VALUES_STATE_KEY] = remembered[HEAD_VALUES_STATE_KEY]

    messages, update, _ = await reissue_head_after_compact(state, _compacted())

    text = str(messages[2].content)
    assert _head_keys(text) == {"task", "scope", "instructions", "todos"}
    assert TASK in text and TODOS in text
    assert update[SEEN_STATE_KEY]["task"] == value_fingerprint(TASK)


@pytest.mark.asyncio
async def test_pipelines_without_definition_are_untouched() -> None:
    messages = _compacted()
    assert await reissue_head_after_compact({"messages": messages}, messages) == (messages, {}, None)


# --- agent 节点接线：压缩成功、保守裁剪、压缩后模型故障恢复 -------------------------


class _Engine:
    def __init__(self, error: BaseException | None = None) -> None:
        self.calls: list[list] = []
        self._error = error

    async def get_model(self, _model_id):
        engine = self

        class _Bound:
            def bind(self, **_kwargs):
                return self

            async def ainvoke(self, messages):
                engine.calls.append(list(messages))
                if engine._error is not None:
                    raise engine._error
                return AIMessage(content="ok")

        class _LLM:
            def bind_tools(self, _tools):
                return _Bound()

        return _LLM()

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


def _node_state() -> dict[str, Any]:
    return {
        "messages": [HumanMessage(content="<definition-head>\ntask: 旧\n</definition-head>"), AIMessage(content="x")],
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
        "chat_mode": "agent",
        "long_term_memory": "",
        # 让新周期的快照基线有值：preferences 取自全局配置，测试里为空（基线记 None）。
        "subagent_catalog": SUBAGENTS,
        "plugin_bindings": [BINDING],
        SEEN_STATE_KEY: _old_seen(),
        HEAD_VALUES_STATE_KEY: {"scope": SCOPE, "instructions": INSTRUCTIONS, "plugins": PLUGINS, "mode": "m"},
        "harness": True,
        "task_brief": TASK,
        "plan_todos": [{"content": "改接口", "status": "in_progress"}],
        "current_todo_index": 0,
    }


async def _run_node(monkeypatch, compacted_messages: list, *, succeeded: bool, engine: _Engine) -> dict[str, Any]:
    async def fake_compact(_messages, _state, _engine, _registry, config=None, main_prefix=None):
        return list(compacted_messages), True, succeeded, 0, False, None

    monkeypatch.setattr(agent_node_module, "_maybe_compact", fake_compact)
    return await _run_real_node(monkeypatch, engine)


async def _run_real_node(monkeypatch, engine: _Engine) -> dict[str, Any]:
    stored: dict[str, Any] = {"t-reissue": _cycle(anchor="old-anchor")}

    async def read(_proxy, thread_id: str):
        return stored.get(thread_id)

    async def commit(_proxy, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]):
        stored[thread_id] = cycle
        return {"committed": True, "cycle_id": cycle["cycle_id"]}

    monkeypatch.setattr(RustSecurityProxy, "read_context_cycle", read)
    monkeypatch.setattr(RustSecurityProxy, "commit_context_cycle", commit)
    node = make_agent_node(engine=engine, tools=[], prompt_builder=PromptBuilder())
    token = current_thread_id.set("t-reissue")
    try:
        update = await node(_node_state())
    finally:
        current_thread_id.reset(token)
    update["_stored_cycle"] = stored["t-reissue"]
    return update


def _sent_head(messages: list) -> str:
    texts = [str(m.content) for m in messages if isinstance(m, HumanMessage) and CONTEXT_RESET_TEXT in str(m.content)]
    assert len(texts) == 1
    return texts[0]


def _assert_reset(update: dict[str, Any]) -> None:
    baseline = update["_stored_cycle"]["baseline"]
    seen = update[SEEN_STATE_KEY]
    assert baseline["subagents"] == value_fingerprint(SUBAGENTS)
    assert isinstance(baseline["plugins"], str) and baseline["plugins"] != value_fingerprint("旧插件")
    assert baseline["preferences"] is None
    for key in SNAPSHOT_HEAD_KEYS:
        assert seen.get(key) == baseline[key]
    assert {key for key in seen if key in SNAPSHOT_HEAD_KEYS} == {"subagents", "plugins"}
    assert {key for key in seen if key not in SNAPSHOT_HEAD_KEYS} == {"scope", "instructions", "todos", "task"}
    assert seen["task"] == value_fingerprint(TASK) and seen["scope"] == value_fingerprint(SCOPE)
    assert "mode" not in seen


def _assert_full_head(text: str) -> None:
    """补发的 head 带 task、scope、instructions、todos 的当前值，不带快照键与 mode。"""
    assert _head_keys(text) == {"task", "scope", "instructions", "todos"}
    assert not _head_keys(text) & {*SNAPSHOT_HEAD_KEYS, "mode"}
    for value in (TASK, SCOPE, INSTRUCTIONS, "\ntodos: <todos(1/1):改接口>\n"):
        assert value in text


@pytest.mark.asyncio
async def test_agent_node_reissues_head_after_successful_compaction(monkeypatch) -> None:
    engine = _Engine()
    update = await _run_node(monkeypatch, _compacted(), succeeded=True, engine=engine)

    sent = [m for m in engine.calls[0] if not isinstance(m, SystemMessage)]
    assert sent[0].content == SUMMARY and sent[1].content == "技能附件"
    assert CONTEXT_RESET_TEXT in str(sent[2].content)
    _assert_full_head(str(sent[2].content))
    assert update["context_cycle"]["cycle_id"] != "c-new"
    _assert_reset(update)
    assert _sent_head(update["messages"])


@pytest.mark.asyncio
async def test_agent_node_reissues_head_after_conservative_reduction(monkeypatch) -> None:
    engine = _Engine()
    kept = [HumanMessage(content="最近一条用户消息（正文）"), AIMessage(content="最近回答")]
    update = await _run_node(monkeypatch, kept, succeeded=False, engine=engine)

    sent = [m for m in engine.calls[0] if not isinstance(m, SystemMessage)]
    assert sent[:2] == kept
    assert CONTEXT_RESET_TEXT in str(sent[-1].content)
    _assert_full_head(str(sent[-1].content))
    _assert_reset(update)


@pytest.mark.asyncio
async def test_model_recovery_commits_the_reissued_head(monkeypatch) -> None:
    error = LLMRetryExhausted(TimeoutError("t"), source="agent", thread_id="t-reissue", model_key="m", retries=3)
    update = await _run_node(monkeypatch, _compacted(), succeeded=True, engine=_Engine(error))

    assert update["recoverable_model_failure"] is True
    committed = [m for m in update["messages"] if not isinstance(m, RemoveMessage)]
    assert committed[0].content == SUMMARY
    assert committed[2].content == _sent_head(update["messages"])
    _assert_full_head(committed[2].content)
    _assert_reset(update)


# --- 换入与同步压缩共用节点里唯一一次 enter_request_cycle（非阻断式上下文压缩设计 §4.7）--------


def _tail() -> list:
    return [
        AIMessage(content="", id="lc_run--1", tool_calls=[{"id": "c1", "name": "read", "args": {}}]),
        ToolMessage(content="结果", tool_call_id="c1"),
    ]


def _background_stage(stage_messages: list | None) -> Any:
    async def stage(messages, *_args, **_kwargs):
        if stage_messages is None:
            return BackgroundStage(messages=messages)
        return BackgroundStage(
            messages=list(stage_messages), spliced=True, handled=True, payload={COMPACT_PAYLOAD_COMPACTION_ID: "j"}
        )

    return stage


@pytest.mark.asyncio
async def test_background_splice_opens_a_cycle_and_reissues_after_the_tail(monkeypatch) -> None:
    """真实 ``_maybe_compact`` 收到换入结果：同样开新周期、重置 seen，补发接在保留尾部之后。"""
    spliced = [*_compacted(), *_tail()]
    monkeypatch.setattr(support_module, "background_compact_stage", _background_stage(spliced))
    engine = _Engine()
    update = await _run_real_node(monkeypatch, engine)

    sent = [m for m in engine.calls[0] if not isinstance(m, SystemMessage)]
    assert sent[: len(spliced)] == spliced and len(sent) == len(spliced) + 1
    assert CONTEXT_RESET_TEXT in str(sent[-1].content)
    _assert_full_head(str(sent[-1].content))
    _assert_reset(update)


@pytest.mark.asyncio
async def test_sync_compaction_opens_a_cycle_and_reissues_after_the_summary(monkeypatch) -> None:
    """真实 ``_maybe_compact`` 走同步压缩：与换入经同一次 ``enter_request_cycle`` 开周期并补发。"""
    result = CompactResult(
        summary_msg=HumanMessage(content=SUMMARY),
        summary_text=SUMMARY,
    )

    async def compact(*_args, **_kwargs):
        return result

    monkeypatch.setattr(support_module, "background_compact_stage", _background_stage(None))
    monkeypatch.setattr(support_module, "should_autocompact", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(support_module, "compact_conversation", compact)
    engine = _Engine()
    update = await _run_real_node(monkeypatch, engine)

    sent = [m for m in engine.calls[0] if not isinstance(m, SystemMessage)]
    assert sent[0].content == SUMMARY
    assert CONTEXT_RESET_TEXT in str(sent[1].content) and len(sent) == 2
    _assert_full_head(str(sent[1].content))
    _assert_reset(update)
