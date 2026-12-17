"""独立子代理的任务消息：head 写 time、scope 与 from，body 是主 Agent 下发的任务（Definition 方案第五期）。

- time 与 from 每次都写（from 标明 body 来源，用户直接对话上线后会出现 user）；scope 沿用父轮冻结的访问范围，隔离 operator 再接上工作树说明。
- 只写模型还没看到的值：operator 跨轮复用时按实例记忆里的 ``definition_seen`` 比较，
  scope 没变就不重发；旧实例记忆里没有 seen，按"没看到过"补发一次。
- 带记忆（分叉）的子代理沿用父请求的 system 与消息格式，不经过这里。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from app.agent.prompts.definition import (
    HEAD_VALUES_STATE_KEY,
    SEEN_STATE_KEY,
    advance_seen,
    compose_message,
    decide_head,
    turn_head_values,
)
from app.agent.prompts.definition_keys import FROM_MAIN, HEAD_FROM, HEAD_SCOPE, HEAD_TIME

if TYPE_CHECKING:
    from app.tools.delegate_worktree import WorktreeRun

logger = logging.getLogger(__name__)


async def _parent_scope() -> dict[str, Any]:
    try:
        from app.agent.prompts.scope_hint import get_cached_scope

        return dict(await get_cached_scope())
    except Exception:
        logger.debug("Subagent scope unavailable", exc_info=True)
        return {}


async def subagent_head_values(worktree_brief: str = "", source: str = FROM_MAIN) -> dict[str, str | None]:
    """本次 run 的 head 取值。取不到访问范围时 scope 不参与，免得被当成"范围已清空"。"""
    from app.api.agent.definition_message import scope_value, time_value

    values: dict[str, str | None] = {HEAD_TIME: time_value(), HEAD_FROM: source}
    info = await _parent_scope()
    scope = "\n".join(part for part in (scope_value(info) if info else "", worktree_brief.strip()) if part)
    if scope:
        values[HEAD_SCOPE] = scope
    return values


def compose_task_message(
    task: str,
    values: Mapping[str, str | None],
    restored_state: Mapping[str, Any],
) -> tuple[str, dict[str, Any]]:
    """任务消息全文，以及要并进子图初始 state 的 seen 与 head 取值。"""
    raw_seen = restored_state.get(SEEN_STATE_KEY)
    seen = dict(raw_seen) if isinstance(raw_seen, Mapping) else {}
    decision = decide_head(values, seen)
    content = compose_message(head=decision.entries, body=task)
    return content, {
        SEEN_STATE_KEY: advance_seen(seen, decision.state),
        HEAD_VALUES_STATE_KEY: turn_head_values(values),
    }


async def subagent_task_message(
    task: str,
    restored_state: Mapping[str, Any],
    worktree: WorktreeRun | None = None,
    *,
    source: str = FROM_MAIN,
) -> tuple[str, dict[str, Any]]:
    """独立子代理本次 run 的任务消息与对应的 state 更新；``source`` 写进 head 的 ``from``。"""
    values = await subagent_head_values(worktree.brief() if worktree is not None else "", source)
    return compose_task_message(task, values, restored_state)
