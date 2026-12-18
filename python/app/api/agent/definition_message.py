"""把一次请求的环境与要求写成用户消息的 head / foot（方案 §4.1、§4.3）。

本模块只负责"各键本轮的值是什么"；只发变化、书写与转义在 `prompts.definition`。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any

from app.agent.nodes.definition_reissue import CONTEXT_RESET_TEXT
from app.agent.nodes.system_message import FOOT_CONTEXT_RESET, FOOT_HARNESS, legacy_system_text
from app.agent.prompts.cicd_prompt import cicd_value
from app.agent.prompts.cli_head import CLI_INDEX_HEAD_PROVIDER
from app.agent.prompts.definition import (
    SNAPSHOT_HEAD_KEYS,
    HeadDecision,
    advance_seen,
    baseline_state,
    compose_message,
    decide_head,
    fold_states,
    is_reset_state,
    unknown_state,
)
from app.agent.prompts.definition_keys import (
    HEAD_CICD,
    HEAD_FOCUS,
    HEAD_HOOKS,
    HEAD_INSTRUCTIONS,
    HEAD_INTERRUPT,
    HEAD_MODE,
    HEAD_OPENNOW,
    HEAD_RECENT_EDITS,
    HEAD_REFERENCES,
    HEAD_SCOPE,
    HEAD_TASK,
    HEAD_THREAD_MEMORY,
    HEAD_TIME,
    HEAD_TODOS,
    HOOK_HEAD_KEYS_MAX,
    HOOK_HEAD_VALUE_MAX,
    hook_head_key,
)
from app.agent.prompts.definition_providers import SKILLS_PROVIDER, HeadProvider, SkipValue
from app.agent.prompts.focus_prompt import focus_context
from app.agent.prompts.harness_messages import plan_progress_value
from app.agent.prompts.inbox_head import INBOX_HEAD_PROVIDER
from app.agent.prompts.interrupt_head import interrupt_value
from app.agent.prompts.mcp_head import MCP_HEAD_PROVIDER
from app.agent.prompts.runtime_hint import remote_runtime_hint
from app.agent.prompts.scope_hint import LEFT_WORKTREE_SENTENCE, WORKTREE_SENTENCE_LEAD, scope_hint_text
from app.agent.prompts.workspace_head import lite_todos_head, opennow_value, recent_edits_value

from .contracts import FocusContext, HistoryItem
from .definition_foot import plan_value, requested_skills_value, user_turn_foot
from .definition_master_slave import THREAD_LINK_PROVIDERS
from .reference_context import references_head, references_value, refs_head_ctx

#: 历史里带 definitionState 的消息：用户消息的 head 与工具结果的 reminder。
logger = logging.getLogger(__name__)

_STATE_ROLES = frozenset({"human", "user", "tool"})
_HUMAN_ROLES = frozenset({"human", "user"})
#: 旧版工作树说明写在正文里，改变的是模型对访问范围的认知。
_LEGACY_WORKTREE_STATE = unknown_state((HEAD_SCOPE,))
INSTRUCTIONS_INTRO = (
    "The paths touched this turn follow the project instructions below; "
    "where they differ from <project_instructions> in system, these win:"
)


def time_value(now: datetime | None = None) -> str:
    """UTC 时间精确到分钟，附本机时区名与偏移；不写本地时间，免得模型自己换算出错。"""
    local = (now or datetime.now(UTC)).astimezone()
    offset = local.utcoffset()
    minutes = int(offset.total_seconds() // 60) if offset is not None else 0
    sign = "+" if minutes >= 0 else "-"
    hours, rest = divmod(abs(minutes), 60)
    utc = local.astimezone(UTC).strftime("%Y-%m-%dT%H:%MZ")
    zone = local.tzname() or ""
    zone_part = f"{zone} " if zone else ""
    return f"{utc} · {zone_part}(UTC{sign}{hours:02d}:{rest:02d})"


def _unbracket(text: str) -> str:
    text = text.strip()
    return text[1:-1] if text.startswith("[") and text.endswith("]") else text


def scope_value(info: dict[str, Any]) -> str:
    """文件访问范围；SSH 工作区附远端运行环境。"""
    parts = [_unbracket(scope_hint_text(info)), _unbracket(remote_runtime_hint(info))]
    return "\n".join(part for part in parts if part)


def focus_value(focus: FocusContext | None) -> str:
    if focus is None:
        return ""
    return focus_context(focus.system_prompt, [t.model_dump() for t in focus.terminals], focus.remote)


def hooks_value(patches: Sequence[str]) -> str:
    return "\n\n".join(patch.strip() for patch in patches if isinstance(patch, str) and patch.strip())


def hook_head_providers(patches_by_hook: Sequence[tuple[str, Sequence[str]]]) -> tuple[HeadProvider, ...]:
    """每个产出补丁的 hook 一个 `hook.<id>` 提供者（收尾方案 §4.2）。

    *patches_by_hook* 按执行顺序（优先级）排列；超过 `HOOK_HEAD_KEYS_MAX` 的丢弃靠后的并记审计日志。
    单键取值截到 `HOOK_HEAD_VALUE_MAX`；hook_id 不合键名规则的拒收并记日志。
    """
    values: dict[str, str] = {}
    dropped: list[str] = []
    for hook_id, patches in patches_by_hook:
        value = hooks_value(patches)[:HOOK_HEAD_VALUE_MAX]
        if not value:
            continue
        try:
            key = hook_head_key(hook_id)
        except ValueError:
            logger.warning("hook head key rejected: invalid hook_id %r", hook_id)
            continue
        if len(values) < HOOK_HEAD_KEYS_MAX:
            values[key] = value
        else:
            dropped.append(hook_id)
    if dropped:
        logger.warning("hook head keys over limit %d, dropped: %s", HOOK_HEAD_KEYS_MAX, ",".join(dropped))
    return tuple(HeadProvider(key=key, compute=lambda _ctx, v=value: v) for key, value in sorted(values.items()))


def instructions_value(*, active: str, root: str) -> str:
    """代码引用让本轮适用的规则集与工作区根规则不同时才有值；相同时为空，表示以 system 为准。"""
    text = active.strip()
    if not text or text == root.strip():
        return ""
    return f"{INSTRUCTIONS_INTRO}\n\n{text}"


# foot 取值已拆到 definition_foot、references 拆到 reference_context；这里继续导出，调用方的 import 路径不变。
__all__ = ["plan_value", "references_value", "refs_head_ctx", "requested_skills_value", "user_turn_foot"]


def decide_turn_head(
    values: Mapping[str, str | None], history: Sequence[HistoryItem] | None, baseline: Mapping[str, Any]
) -> tuple[HeadDecision, dict[str, str]]:
    """本轮 head 与它发出后模型看到的值（轮内 reminder 与系统消息从这里接着比较）。

    模型此刻看到的各键：周期基线（system 快照段里的值）之上，按顺序叠加历史里用户消息 head
    与工具结果 reminder 发过的键。正文里带过旧版工作树说明的消息之后，scope 记为未知。
    """
    seen = history_seen(history, baseline)
    head = decide_head(_note_left_worktree(values, history), seen)
    return head, advance_seen(seen, head.state)


def _note_left_worktree(
    values: Mapping[str, str | None], history: Sequence[HistoryItem] | None
) -> Mapping[str, str | None]:
    """历史里模型看过工作树里的范围（旧版正文说明或 head 里的工作树说明）而现在已不在时，scope 末尾说清。"""
    scope = values.get(HEAD_SCOPE)
    if not scope or WORKTREE_SENTENCE_LEAD in scope:
        return values
    saw_worktree = any(
        item.legacy_worktree_note
        or ((item.type or item.role) in _HUMAN_ROLES and WORKTREE_SENTENCE_LEAD in (item.content or ""))
        for item in history or []
    )
    return {**values, HEAD_SCOPE: f"{scope}\n{LEFT_WORKTREE_SENTENCE}"} if saw_worktree else values


def history_seen(history: Sequence[HistoryItem] | None, baseline: Mapping[str, Any]) -> dict[str, str]:
    """本轮消息发出前模型看到的各键取值指纹。"""
    states: list[Mapping[str, Any] | None] = [baseline_state(baseline)]
    for item in history or []:
        if (item.type or item.role) not in _STATE_ROLES:
            continue
        if is_reset_state(item.definition_state):
            # 压缩后补发的 head：与运行时一样从周期基线重新起算，之前（含换入保留的尾部）发过的键不再作数。
            states = [baseline_state(baseline)]
        states.append(item.definition_state)
        if item.legacy_worktree_note:
            states.append(_LEGACY_WORKTREE_STATE)
    return fold_states(states)


def resume_turn_content(
    head: HeadDecision | None,
    seen: dict[str, str] | None,
    history: Sequence[HistoryItem] | None,
    baseline: Mapping[str, Any],
    *,
    harness_text: str | None,
    compact_resume: bool,
) -> tuple[str | None, dict[str, str] | None]:
    """没有用户消息的一轮要追加的系统生成消息与与之一致的 seen。

    Harness 续跑把 head 写进续跑说明；压缩后恢复时历史里只有摘要，head 随 context_reset 补上；
    其余（主动压缩、没有变化的键）不发消息，seen 停在历史叠加的结果，不记为已发。
    """
    if head is None:
        return (legacy_system_text(FOOT_HARNESS, harness_text) if harness_text is not None else None), seen
    if harness_text is not None:
        return compose_message(head=head.entries, foot={FOOT_HARNESS: harness_text}), seen
    if compact_resume and head.entries:
        return compose_message(head=head.entries, foot={FOOT_CONTEXT_RESET: CONTEXT_RESET_TEXT}), seen
    return None, history_seen(history, baseline)


def _resuming(ctx: Mapping[str, Any]) -> bool:
    return ctx["harness_snapshot"] is not None


def _todos(ctx: Mapping[str, Any]) -> str:
    snapshot = ctx["harness_snapshot"]
    if snapshot is None:
        value = lite_todos_head([(item.content, item.status) for item in ctx["todos"]])
        if value is None:
            raise SkipValue
        return value
    return plan_progress_value(snapshot.get("plan_todos") or [], int(snapshot.get("current_todo_index") or 0))


def _snapshot_key(key: str) -> HeadProvider:
    return HeadProvider(key=key, compute=lambda ctx: ctx["snapshot_values"][key])


#: 轮初 head 的提供者，顺序即计算顺序（书写顺序由 `definition.HEAD_KEYS` 决定）。
#: ctx 字段由 `prepare_invocation` 填写。
TURN_PROVIDERS: tuple[HeadProvider, ...] = (
    HeadProvider(key=HEAD_TIME, compute=lambda _ctx: time_value()),
    # 取不到访问范围（冷启动 Host 未就绪）时 scope 本轮不参与：发空值会被当成"范围已清空"。
    HeadProvider(
        key=HEAD_SCOPE,
        compute=lambda ctx: scope_value(ctx["scope_snapshot"]),
        applies=lambda ctx: bool(ctx["scope_snapshot"]),
    ),
    HeadProvider(
        key=HEAD_INSTRUCTIONS,
        compute=lambda ctx: instructions_value(active=ctx["active_instructions"], root=ctx["root_instructions"]),
    ),
    *(_snapshot_key(key) for key in SNAPSHOT_HEAD_KEYS),
    HeadProvider(key=HEAD_MODE, compute=lambda ctx: ctx["mode"]()),
    # 协作 / 主从对话关系（含改名前旧键的清空），见 definition_master_slave。
    *THREAD_LINK_PROVIDERS,
    SKILLS_PROVIDER,
    # Complex 档的待办是 Planner 进度：续跑时取自快照，其余在轮内随 Harness 的系统消息发出。
    HeadProvider(
        key=HEAD_TODOS,
        compute=_todos,
        applies=lambda ctx: _resuming(ctx) or (ctx["todos"] is not None and not ctx["harness"]),
    ),
    HeadProvider(
        key=HEAD_TASK, compute=lambda ctx: str(ctx["harness_snapshot"].get("task_brief") or ""), applies=_resuming
    ),
    # 本人待办计数（待接受 / 逾期）：远端渠道、无人值守不出值，宿主拒绝或不可用时也不出值。
    INBOX_HEAD_PROVIDER,
    # 会话级记忆：读失败（None）时本轮不出值，模型看到的保持原样；空串表示已清空。
    HeadProvider(
        key=HEAD_THREAD_MEMORY,
        compute=lambda ctx: ctx["thread_memory"],
        applies=lambda ctx: ctx.get("thread_memory") is not None,
    ),
    HeadProvider(
        key=HEAD_OPENNOW,
        compute=lambda ctx: opennow_value(ctx["open_files"], ctx["scope_snapshot"]),
        applies=lambda ctx: ctx["open_files"] is not None,
    ),
    HeadProvider(
        key=HEAD_RECENT_EDITS,
        compute=lambda ctx: recent_edits_value(ctx["recent_edits"], ctx["scope_snapshot"]),
        applies=lambda ctx: ctx["recent_edits"] is not None,
    ),
    HeadProvider(key=HEAD_FOCUS, compute=lambda ctx: focus_value(ctx["focus"])),
    HeadProvider(key=HEAD_CICD, compute=lambda ctx: cicd_value(ctx.get("cicd"))),
    MCP_HEAD_PROVIDER,
    CLI_INDEX_HEAD_PROVIDER,
    # hook 各自的键由 `hook_head_providers` 动态生成；固定键恒为空，旧历史发过的只清空一次，
    # 它出现在取值里也表示本轮算过 hook，没再产出的 `hook.<id>` 由 `decide_head` 写清空。
    HeadProvider(key=HEAD_HOOKS, compute=lambda _ctx: ""),
    HeadProvider(key=HEAD_REFERENCES, compute=references_head),
    HeadProvider(key=HEAD_INTERRUPT, compute=lambda ctx: interrupt_value(ctx["interrupt"]) or ""),
)


def turn_providers(ctx: Mapping[str, Any]) -> tuple[HeadProvider, ...]:
    """本轮的全部轮初提供者：固定键加上本轮产出补丁的各 hook（ctx 的 `hook_patches_by_hook`）。"""
    grouped = ctx.get("hook_patches_by_hook") or ()
    return (*TURN_PROVIDERS, *hook_head_providers([(hook_id, [p.content for p in ps]) for hook_id, ps in grouped]))
