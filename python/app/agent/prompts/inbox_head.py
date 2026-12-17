"""本人待办计数在 head 里的落点：``inbox`` 键（0.4.7 P7，方案 §A4 / §6.1）。

- 取值 ``待接受 {n} / 逾期 {m}``，只有两个数，不带时间戳与条目；两个数都为 0 时为空串：模型看过非零值
  时写一次清空，从来没看过时不出该键。只发变化沿用 ``decide_head``。
- 轮初（:data:`INBOX_HEAD_PROVIDER`）算一次；本批工具里有 ``issue`` 时（:data:`INBOX_TOOL_RESULT_PROVIDER`）
  再算一次，接受 / 新建待办后计数立即跟上。
- 不出值（模型看到的保持原样）：远端渠道的轮次、无人值守、团队与 Task Builder、没有对话 id；
  宿主拒绝（外部任务的会话，``ISSUE_AGENT_INBOX_DENIED``）或不可用时也不出值（:class:`SkipValue`），
  绝不写成「计数归零」，也绝不让这一轮失败。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from app.agent.prompts.definition_keys import HEAD_INBOX
from app.agent.prompts.definition_providers import TOOL_RESULT, HeadProvider, SkipValue
from app.agent.services.ability_visibility import TASK_BUILDER_METADATA_KEY, TEAM_METADATA_KEY
from app.agent.services.mode_policy import is_remote_surface
from app.runtime.context import fs_scope_thread_id
from app.tools.issue_constants import ISSUE_TOOL_NAME
from app.tools.issue_inbox_constants import INBOX_HEAD_FORMAT

#: head / reminder 计算上下文里的键（``prepare_invocation`` 与 ``definition_reminder`` 填写）。
SURFACE_CTX_KEY = "surface"
UNATTENDED_CTX_KEY = "unattended"
#: 轮内：本批执行过的工具名。
TOOL_NAMES_CTX_KEY = "tool_names"


def inbox_value(pending_accept: int, overdue: int) -> str:
    """两个数都为 0 时为空串（省略）；否则 ``待接受 {n} / 逾期 {m}``。"""
    if pending_accept <= 0 and overdue <= 0:
        return ""
    return INBOX_HEAD_FORMAT.format(pending=max(pending_accept, 0), overdue=max(overdue, 0))


def inbox_applies(ctx: Mapping[str, Any]) -> bool:
    """本人在场的本地对话才出值：远端渠道、无人值守、团队、Task Builder、没有对话 id 都不出。"""
    if is_remote_surface(str(ctx.get(SURFACE_CTX_KEY) or "")):
        return False
    if ctx.get(UNATTENDED_CTX_KEY):
        return False
    if ctx.get(TEAM_METADATA_KEY) or ctx.get(TASK_BUILDER_METADATA_KEY):
        return False
    return bool(fs_scope_thread_id())


async def _head_value(_ctx: Mapping[str, Any]) -> str:
    from app.tools.issue_inbox_summary import InboxSummaryUnavailable, fetch_counts

    try:
        counts = await fetch_counts(str(fs_scope_thread_id() or ""))
    except InboxSummaryUnavailable as error:
        raise SkipValue from error
    return inbox_value(counts.pending_accept, counts.overdue)


#: head 的 ``inbox`` 键（轮初）。
INBOX_HEAD_PROVIDER = HeadProvider(key=HEAD_INBOX, compute=_head_value, applies=inbox_applies)


def batch_used_issue_tool(tool_names: Iterable[str]) -> bool:
    return ISSUE_TOOL_NAME in set(tool_names)


def _in_turn_applies(ctx: Mapping[str, Any]) -> bool:
    return batch_used_issue_tool(ctx.get(TOOL_NAMES_CTX_KEY) or ()) and inbox_applies(ctx)


#: 轮内同一个 ``inbox`` 键：本批工具里有 ``issue`` 时重算，变了就写成 reminder。
INBOX_TOOL_RESULT_PROVIDER = HeadProvider(
    key=HEAD_INBOX, compute=_head_value, events=frozenset({TOOL_RESULT}), applies=_in_turn_applies
)
