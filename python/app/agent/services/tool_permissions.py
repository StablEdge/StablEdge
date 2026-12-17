"""Tool permission management — Claude Code-style user confirmation.

When a skill defines ``allowed_tools``, tools NOT in that list require
explicit user approval before execution.  This module manages the async
handshake: the tool_node pauses via ``request_approval`` (which fires a
custom SSE event and waits on an ``asyncio.Event``), and the HTTP
endpoint calls ``submit_approval`` when the user responds.

「本轮不再询问」的有效期是**一轮对话**：`start_turn` 在每次收到用户消息时清掉该
会话上一轮的放行记录，下一轮重新确认。有效期内的记账粒度见 `request_approval`
的 ``session_key``。

放行有两档粒度，由提交时的 ``session_scope`` 选定：

- ``category``（默认）：只买断该 ``session_key`` 一类，别的类别照旧询问；
- ``turn``：买断本轮**所有**允许总放行的类别，记在保留键 [`TURN_WIDE_SESSION_KEY`]
  上。哪些类别不允许被总放行由调用方通过 ``turn_wide_allowed`` 声明（判定在
  `file_approval.allows_turn_wide`，本模块不持有策略）。
"""

from __future__ import annotations

import logging
from enum import StrEnum
from typing import Any

from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_TOOL_PERMISSION_REQUEST
from app.agent.services.approval_edits import card_edits, editable_keys
from app.agent.services.approval_pending import PendingApproval as _PendingApproval
from app.agent.services.approval_recheck import Recheck, wait_with_recheck
from app.agent.services.card_timeouts import CARD_CATEGORY_OTHER, finish_deadline, start_deadline
from app.agent.services.memory_proposal_groups import MemoryProposalGroups
from app.agent.services.thread_runtime_constants import META_PARENT_THREAD_ID
from app.agent.services.unattended_policy import (
    decide_approval_from_metadata,
    is_unattended_metadata,
)
from app.primitives.config import RunnableConfig
from app.tools import card_mirror

logger = logging.getLogger(__name__)

APPROVAL_TIMEOUT_SECONDS = 60

#: 「本轮全部允许」的保留记账键。工具名与确认类别都不含 ``*``，不会与之相撞。
TURN_WIDE_SESSION_KEY = "*"

SESSION_SCOPE_CATEGORY = "category"
SESSION_SCOPE_TURN = "turn"


class ApprovalOutcome(StrEnum):
    APPROVED = "approved"
    REJECTED = "rejected"
    TIMEOUT = "timeout"


class ToolPermissionManager:
    """Singleton-style manager (one per process) for pending tool approvals."""

    def __init__(self) -> None:
        self._pending: dict[str, _PendingApproval] = {}
        self._session_approved: set[tuple[str, str]] = set()
        #: 已批准调用里用户在卡上改过的参数；确认门用 `take_edits` 取走。
        self._edits: dict[str, dict[str, str]] = {}
        #: 长期记忆合卡与离开等待的原因（Q-286，见 `memory_proposal_groups`）。
        self.groups = MemoryProposalGroups()

    def pending_cards(self, thread_id: str) -> list[_PendingApproval]:
        """该对话里还在等用户点允许 / 拒绝的确认卡，按出卡先后（只读快照，不阻塞）。"""
        return [pending for pending in list(self._pending.values()) if pending.owner_thread_id == thread_id]

    def pending_count(self, thread_id: str) -> int:
        """该对话里还在等用户点允许 / 拒绝的确认卡数。"""
        return len(self.pending_cards(thread_id))

    def nudge(self, approval_id: str) -> bool:
        """唤醒一张等待中的卡去复查（见 `approval_recheck`）；卡已不在等待时返回 False。"""
        pending = self._pending.get(approval_id)
        if pending is None or pending.answered:
            return False
        pending.nudged = True
        pending.event.set()
        return True

    def take_edits(self, approval_id: str) -> dict[str, str]:
        """取走（并清掉）这次批准随卡回传、已过白名单的参数改动；没有则为空。"""
        return self._edits.pop(approval_id, {})

    def reset_session(self) -> None:
        """Clear all session-level auto-approvals (call on new conversation)."""
        self._session_approved.clear()
        self._pending.clear()
        self._edits.clear()
        self.groups.clear()

    def start_turn(self, scope_key: str) -> None:
        """新一轮对话开始：丢弃该会话上一轮的「本轮不再询问」。

        放行只在**本轮**有效——用户为了让 agent 跑完这一轮而放行，不代表下一轮
        （可能是完全不同的任务）也默认放行。其它会话的记录不受影响。
        """
        self._session_approved = {entry for entry in self._session_approved if entry[0] != scope_key}

    def add_session_approval(self, scope_key: str, session_key: str) -> None:
        """Grant blanket approval for *session_key* within one conversation scope."""
        self._session_approved.add((scope_key, session_key))

    def is_session_approved(self, scope_key: str, session_key: str) -> bool:
        return (scope_key, session_key) in self._session_approved

    @staticmethod
    def approval_scope_key(approval_id: str) -> str:
        """Use the thread prefix in ``{thread_id}:{tool}:{call_id}`` as HITL scope."""
        return approval_id.split(":", 1)[0] if ":" in approval_id else ""

    async def request_approval(
        self,
        approval_id: str,
        tool_name: str,
        tool_input: dict[str, Any],
        config: RunnableConfig,
        event_extra: dict[str, Any] | None = None,
        timeout_seconds: float | None = None,
        allow_session_wide: bool = True,
        session_key: str = "",
        turn_wide_allowed: bool = False,
    ) -> bool:
        """Compatibility wrapper for callers that only need allow/deny."""
        outcome = await self.request_approval_outcome(
            approval_id=approval_id,
            tool_name=tool_name,
            tool_input=tool_input,
            config=config,
            event_extra=event_extra,
            timeout_seconds=timeout_seconds,
            allow_session_wide=allow_session_wide,
            session_key=session_key,
            turn_wide_allowed=turn_wide_allowed,
        )
        return outcome is ApprovalOutcome.APPROVED

    async def request_approval_outcome(
        self,
        approval_id: str,
        tool_name: str,
        tool_input: dict[str, Any],
        config: RunnableConfig,
        event_extra: dict[str, Any] | None = None,
        timeout_seconds: float | None = None,
        allow_session_wide: bool = True,
        session_key: str = "",
        turn_wide_allowed: bool = False,
        timeout_category: str = CARD_CATEGORY_OTHER,
        recheck: Recheck | None = None,
    ) -> ApprovalOutcome:
        """Dispatch a ``tool_permission_request`` event and block until user responds.

        Returns an explicit approved/rejected/timeout outcome; the event loop stays alive so SSE can flush the event.

        ``event_extra`` merges extra top-level fields into the dispatched event (e.g. ``{"kind": "file_edit"}`` so the
        client renders an editor diff instead of the generic permission card). It never overrides the core
        ``approval_id`` / ``tool_name`` / ``tool_input`` keys.

        ``timeout_seconds`` is a per-call override. Leaving it unset preserves the global HITL timeout; safety
        confirmations use a shorter per-tool timeout without changing conversation-level behavior.

        ``session_key`` 是「本轮不再询问」的记账键（缺省为 ``tool_name``）：同一类确认传同一个键，用户点一次即覆盖整类。
        该键在请求时就写进 pending，提交审批时照用——避免"按 A 写入、按 B 读取"导致放行过却又弹一次。放行到本轮结束为止。

        ``turn_wide_allowed`` 声明该类别可否被「本轮全部允许」买断；它同时决定确认卡上要不要给出总放行按钮（随事件
        下发），以及提交 ``session_scope="turn"`` 时是否真的记到 [`TURN_WIDE_SESSION_KEY`]。

        ``timeout_category`` 是卡片的限时类别（见 `card_timeouts`）：用户设为不限时的
        类别一直等到作答，下发的 ``timeout_seconds`` 为 0。

        ``recheck`` 是卡片被 `nudge` 唤醒时的复查（见 `approval_recheck`）；不传则唤醒无效。长期记忆卡的合卡
        见 `memory_proposal_groups`。
        """
        # 无人值守单点分派（设计 §9.2）：按预声明权限档 + 工具白名单自动
        # 裁决，不 dispatch SSE、不等待——无人值守绝不阻塞等人。
        metadata = dict(config.get("metadata", {}) or {})
        if is_unattended_metadata(metadata):
            decision = decide_approval_from_metadata(metadata, tool_name, tool_input)
            verdict = "approve" if decision else "deny"
            logger.info("Unattended auto-decision for tool '%s' (id=%s): %s", tool_name, approval_id, verdict)
            return ApprovalOutcome.APPROVED if decision else ApprovalOutcome.REJECTED

        scope_key = self.approval_scope_key(approval_id)
        bucket = session_key or tool_name
        turn_wide = allow_session_wide and turn_wide_allowed
        if allow_session_wide and (
            self.is_session_approved(scope_key, bucket)
            or (turn_wide and self.is_session_approved(scope_key, TURN_WIDE_SESSION_KEY))
        ):
            return ApprovalOutcome.APPROVED

        pending = _PendingApproval(
            scope_key=scope_key,
            session_key=bucket,
            allow_session_wide=allow_session_wide,
            turn_wide_allowed=turn_wide,
            editable=editable_keys(tool_name, tool_input),
            owner_thread_id=str(metadata.get(META_PARENT_THREAD_ID) or scope_key),
            tool_name=tool_name,
            tool_input=tool_input,
        )
        self._pending[approval_id] = pending
        seat = self.groups.join(approval_id, pending, tool_name, tool_input, config)
        tool_input = seat.tool_input
        event: dict[str, Any] = dict(event_extra or {})
        event.update(
            {
                "approval_id": approval_id,
                "tool_name": tool_name,
                "tool_input": tool_input,
                # 确认卡要照实说明这次放行覆盖到哪：session_key 决定「本轮都允许
                # ⟨类别⟩」的措辞，turn_wide_allowed 决定要不要给总放行按钮。
                "session_key": bucket,
                "turn_wide_allowed": turn_wide,
                **seat.event_fields(),
            }
        )
        deadline = start_deadline(timeout_category, timeout_seconds or APPROVAL_TIMEOUT_SECONDS)
        event["timeout_seconds"] = deadline.timeout_seconds
        event["timeout_category"] = timeout_category
        seat.open_mirror(lambda: card_mirror.open_confirm(approval_id, tool_name, tool_input, metadata, event_extra))
        try:
            await dispatch(CUSTOM_EVENT_TOOL_PERMISSION_REQUEST, event, strict=True)
            logger.info("Awaiting user approval for tool '%s' (id=%s)", tool_name, approval_id)
            answered = await wait_with_recheck(pending, deadline, seat.recheck(recheck))
        except BaseException as error:
            seat.abort(error)
            raise
        finally:
            self._pending.pop(approval_id, None)
            finish_deadline(deadline)
            self.groups.leave(seat)
        if not answered:
            logger.warning("Approval timed out for %s", approval_id)
            return await seat.settle(ApprovalOutcome.TIMEOUT)
        return await seat.settle(ApprovalOutcome.APPROVED if pending.approved else ApprovalOutcome.REJECTED)

    def submit_approval(
        self,
        approval_id: str,
        approved: bool,
        session_wide: bool = False,
        session_scope: str = SESSION_SCOPE_CATEGORY,
    ) -> bool:
        """Called when the user clicks Allow / Deny; same as `submit_approval_with_tool` without a tool name."""
        return self.submit_approval_with_tool(approval_id, approved, "", session_wide, session_scope)

    def _record_grant(
        self,
        pending: _PendingApproval,
        fallback_key: str,
        session_scope: str,
    ) -> None:
        """按放行档次记账。``turn`` 档在类别不允许总放行时降级为按类别记账。"""
        if not pending.allow_session_wide:
            return
        if session_scope == SESSION_SCOPE_TURN and pending.turn_wide_allowed:
            self.add_session_approval(pending.scope_key, TURN_WIDE_SESSION_KEY)
            return
        bucket = pending.session_key or fallback_key
        if not bucket:
            logger.debug("Missing session_key on pending approval; session_wide ignored")
            return
        self.add_session_approval(pending.scope_key, bucket)

    def submit_approval_with_tool(
        self,
        approval_id: str,
        approved: bool,
        tool_name: str = "",
        session_wide: bool = False,
        session_scope: str = SESSION_SCOPE_CATEGORY,
        edits: dict[str, Any] | None = None,
    ) -> bool:
        """Like :meth:`submit_approval` but accepts the tool_name explicitly.

        记账仍以请求时定下的 ``session_key`` 为准（客户端回传的 ``tool_name`` 只作兜底），
        因此读写键天然一致。``edits`` 是用户在卡上改过的参数，只在批准时按请求时定下的
        白名单收下（见 `approval_edits`），由确认门 `take_edits` 取走后重新校验。合过卡的长期记忆卡
        作答写给全组；卡片已不在等待时返回 False，原因见 ``groups.ended_reason``。
        """
        targets = self.groups.targets(approval_id, self._pending)
        if not targets:
            logger.warning("submit_approval: approval %s is no longer pending", approval_id)
            return False
        for member_id, pending in targets:
            pending.approved = approved
            pending.answered = True
            if edits and (kept := card_edits(member_id, pending.session_key, pending.editable, edits, approved)):
                self._edits[member_id] = kept
            if approved and session_wide:
                self._record_grant(pending, tool_name, session_scope)
            pending.event.set()
        return True


permission_manager = ToolPermissionManager()
