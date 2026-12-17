"""上下文压缩丢掉 head 之后的补发（方案 §5.1 第 236 行、§5.2）。

压缩成功、保守裁剪、压缩后的模型故障恢复都会把消息整体换掉：带 head 的那条用户消息
不在了，``definition_seen`` 却还记着它发过的键，之后的 reminder 与系统消息就不会再写
task、scope、instructions、todos。这里按"周期开始"重置：快照键（preferences、subagents、
plugins）已在新周期的 system 快照段里，记为基线；mode 由新周期的 ``mode_profile`` 冻结为
当前模式，取值为空；其余键清空，并立即追加一条系统生成的消息把当前值补上。
项目根规则与长期记忆只在快照段，不是 head 键。

当前值取自 ``HEAD_VALUES_STATE_KEY``：轮初 head 写入，轮内带 head 的系统消息（Harness 的 task、
todos）随后覆盖，所以压缩前任何一条消息写过的 task 都会补上。Complex 的 task、todos 与技能
另按 state 重算一遍，以最新的进度为准。会话级记忆（轮初出过值时）向宿主重读：轮内写入的条目
只在工具结果里，压缩后就靠这次补发原样带回。
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.agent.context.context_cycle import ContextCycle
from app.agent.nodes.system_message import FOOT_CONTEXT_RESET, system_message
from app.agent.prompts.definition import (
    HEAD_VALUES_STATE_KEY,
    SEEN_STATE_KEY,
    baseline_state,
    fold_states,
    reset_state,
    segmented,
    turn_head_values,
)
from app.agent.prompts.definition_keys import HEAD_TASK, HEAD_THREAD_MEMORY, HEAD_TODOS
from app.agent.prompts.definition_providers import IN_TURN_PROVIDERS, TOOL_PATHS, compute_values
from app.agent.prompts.harness_messages import plan_progress_value
from app.primitives.messages import BaseMessage

__all__ = [
    "CONTEXT_RESET_TEXT",
    "ReissuedHead",
    "cycle_start_seen",
    "reissue_head_after_compact",
    "turn_head_values",
]

CONTEXT_RESET_TEXT = (
    "The context was just compacted; environment notes from earlier messages are no longer in context. "
    "head holds the complete current environment values; rely on it to continue the current task."
)


def cycle_start_seen(cycle_payload: dict[str, Any] | None) -> dict[str, str]:
    """新周期开始时模型看到的值：只有 system 快照段里的快照键。"""
    cycle = ContextCycle.from_payload(cycle_payload)
    return fold_states([baseline_state(cycle.baseline if cycle is not None else {})])


async def _current_head(state: Mapping[str, Any], skill_registry: Any, thread_id: str) -> dict[str, str | None]:
    head: dict[str, str | None] = dict(turn_head_values(state.get(HEAD_VALUES_STATE_KEY) or {}))
    if thread_id and HEAD_THREAD_MEMORY in head:
        from app.tools.thread_memory import load_thread_memory

        if (thread_memory := await load_thread_memory(thread_id)) is not None:
            head[HEAD_THREAD_MEMORY] = thread_memory
    if state.get("harness"):
        brief = str(state.get("task_brief") or "")
        plan_todos = state.get("plan_todos") or []
        if brief:
            head[HEAD_TASK] = brief
        if plan_todos:
            head[HEAD_TODOS] = plan_progress_value(plan_todos, int(state.get("current_todo_index") or 0))
    if skill_registry is not None:
        ctx = {
            "skill_registry": skill_registry,
            "active_skills": sorted(state.get("active_skills") or []),
            "explicit_skills": state.get("explicit_skills") or [],
            "invoked_skills": state.get("invoked_skills") or {},
            "skill_allowed_tools": state.get("skill_allowed_tools") or [],
        }
        head.update(await compute_values(IN_TURN_PROVIDERS, TOOL_PATHS, ctx))
    return head


@dataclass(frozen=True, slots=True)
class ReissuedHead:
    """补发的那条消息全文与它的 definitionState（整体重置），随压缩 payload 交给前端持久化。"""

    text: str
    state: dict[str, Any]


async def reissue_head_after_compact(
    state: Mapping[str, Any],
    messages: list[BaseMessage],
    skill_registry: Any = None,
    thread_id: str = "",
) -> tuple[list[BaseMessage], dict[str, Any], ReissuedHead | None]:
    """压缩后的消息、要并进 state 的 seen 与补发记录；不走分段管线时原样返回。

    补发的消息一律接在末尾（工具结果之后、本次模型调用之前）：保守裁剪与换入保留的尾部带着旧 head，
    插在前面会被后面的旧值覆盖；同步压缩时末尾就是附件之后。前端按同一规则重建：放在压缩时已有的
    最后一条之后（非阻断式上下文压缩设计 §4.6）。
    *state* 里的 ``context_cycle`` 须已是本次请求所在的周期（压缩后已开新周期）。
    """
    if not segmented(state):
        return messages, {}, None
    seen = cycle_start_seen(state.get("context_cycle"))
    head = await _current_head(state, skill_registry, thread_id)
    message, update = system_message({SEEN_STATE_KEY: seen}, FOOT_CONTEXT_RESET, CONTEXT_RESET_TEXT, head=head)
    seen_after = update.get(SEEN_STATE_KEY, seen)
    reissued = ReissuedHead(text=str(message.content), state=reset_state(seen_after))
    return [*messages, message], {SEEN_STATE_KEY: seen_after}, reissued
