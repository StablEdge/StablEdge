"""对话卡片只读镜像进待决面板（待决面板全卡片入表方案 §5.1–§5.2）。

确认卡（审批 / 安全确认）与凭据、密钥变量、登录态、转发确认、插件接入五类提问卡弹出时记一条只读镜像，结算时
改成终态；面板上只能导航到卡片所在处处理，不能在面板里批准或作答。两处接线写法相同：

    mirror = card_mirror.open_confirm(...)   # 提问卡用 open_card(question_id, questions)
    try:
        ...弹卡并等待...
    except BaseException as error:
        mirror.abort(error)                  # 取消 → turn_interrupted，其他异常 → card_cancelled
        raise                                # 原样抛出，不吞 CancelledError / KeyboardInterrupt
    return mirror.settle(outcome)            # 原样返回 outcome

`open_*` 入队一条 ``phase=open`` 快照，`settle` / `abort` 入队一条 ``phase=settled`` 快照，同一张卡只结算
一次。全部只入队（`card_mirror_queue`）、不 await，任何异常都在这里吞掉记日志：镜像绝不影响放行流程与
返回值。适用范围见 `eligible`。
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable, Mapping
from typing import Any, TypeVar

from app.agent.services.thread_runtime_constants import META_PARENT_THREAD_ID
from app.agent.services.unattended_policy import is_unattended_metadata
from app.agent.team.member_scope import current_member
from app.primitives.config import ensure_config
from app.tools import card_mirror_queue
from app.tools.card_mirror_constants import (
    CARD_KIND_CONFIRM,
    PHASE_OPEN,
    PHASE_SETTLED,
    SOURCE_KIND_AGENT_CARD,
    SOURCE_KIND_AGENT_CONFIRM,
    VOID_REASON_CARD_CANCELLED,
    VOID_REASON_TURN_INTERRUPTED,
)
from app.tools.card_mirror_summary import (
    Settlement,
    card_settlement,
    card_spec,
    confirm_settlement,
    confirm_summary,
    confirm_title,
)
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY

logger = logging.getLogger(__name__)

T = TypeVar("T")
_MS_PER_SECOND = 1000


def _now_ms() -> int:
    return int(time.time() * _MS_PER_SECOND)


def eligible(metadata: Mapping[str, Any]) -> bool:
    """本张卡是否镜像：无人值守不镜像；Team 成员（办公室对话里跑的成员子图）镜像，记到办公室对话；
    其他子代理（带 ``parent_thread_id``，含冒泡到父对话的卡，O1）不镜像；其余按本轮是否适用待确定表。
    """
    if is_unattended_metadata(dict(metadata)):
        return False
    if current_member() is not None:
        return True
    if metadata.get(META_PARENT_THREAD_ID):
        return False
    from app.tools.question_scope import question_tools_enabled

    state = {QUESTION_ELIGIBLE_KEY: metadata.get(QUESTION_ELIGIBLE_KEY)}
    return question_tools_enabled(state, {"metadata": dict(metadata)})


class CardMirror:
    """一张卡的镜像句柄；没进镜像范围的卡拿到的是空句柄（`settle` 原样返回、`abort` 什么也不做）。"""

    __slots__ = ("_event", "_resolve", "_settled")

    def __init__(self, event: dict[str, Any] | None = None, resolve: Callable[[Any], Settlement] | None = None):
        self._event = event
        self._resolve = resolve
        self._settled = False

    @property
    def active(self) -> bool:
        return self._event is not None and not self._settled

    def settle(self, result: T) -> T:
        """按卡片结果入队终态快照，原样返回 *result*。"""
        if self.active and self._resolve is not None:
            try:
                self._close(*self._resolve(result))
            except Exception:  # noqa: BLE001 -- 镜像失败不影响返回值
                logger.exception("card mirror settle failed")
        return result

    def abort(self, error: BaseException) -> None:
        """等待被异常打断：取消记 `turn_interrupted`，其他记 `card_cancelled`。调用方随后原样 raise。"""
        if not self.active:
            return
        reason = (
            VOID_REASON_TURN_INTERRUPTED if isinstance(error, asyncio.CancelledError) else VOID_REASON_CARD_CANCELLED
        )
        try:
            self._close(None, reason)
        except Exception:  # noqa: BLE001 -- 取消路径上绝不能再抛别的异常
            logger.exception("card mirror abort failed")

    def _close(self, outcome: str | None, void_reason: str | None) -> None:
        self._settled = True
        payload: dict[str, Any] = {**(self._event or {}), "phase": PHASE_SETTLED, "at_ms": _now_ms()}
        if outcome is not None:
            payload["outcome"] = outcome
        else:
            payload["void_reason"] = void_reason
        card_mirror_queue.enqueue_card(payload)


def _open(snapshot: dict[str, Any], resolve: Callable[[Any], Settlement]) -> CardMirror:
    who = card_mirror_queue.snapshot_identity(with_turn=True)
    if who is None:
        return CardMirror()
    event = {**snapshot, **who}
    card_mirror_queue.enqueue_card({**event, "phase": PHASE_OPEN, "at_ms": _now_ms()})
    return CardMirror(event, resolve)


def open_confirm(
    approval_id: str,
    tool_name: str,
    tool_input: Any,
    metadata: Mapping[str, Any],
    event_extra: Mapping[str, Any] | None,
) -> CardMirror:
    """确认卡弹出时调用（`ToolPermissionManager.request_approval_outcome`）；卡片 id 即 ``approval_id``。"""
    try:
        if not eligible(metadata):
            return CardMirror()
        snapshot = {
            "card_id": approval_id,
            "card_kind": CARD_KIND_CONFIRM,
            "source_kind": SOURCE_KIND_AGENT_CONFIRM,
            "title": confirm_title(tool_name),
            "summary": confirm_summary(tool_name, tool_input, event_extra),
        }
        return _open(snapshot, confirm_settlement)
    except Exception:  # noqa: BLE001 -- 镜像失败不影响确认卡
        logger.exception("card mirror open_confirm failed")
        return CardMirror()


def _current_metadata() -> Mapping[str, Any]:
    return ensure_config().get("metadata") or {}


def open_card(question_id: str, questions: list[dict[str, Any]]) -> CardMirror:
    """提问卡弹出时调用（`ask_user_tool.dispatch_and_wait`，插件接入卡也经它）；只认 `card_spec` 识别的特殊卡，
    普通提问卡返回空句柄。"""
    try:
        spec = card_spec(questions)
        if spec is None or not eligible(_current_metadata()):
            return CardMirror()
        snapshot = {
            "card_id": question_id,
            "card_kind": spec.card_kind,
            "source_kind": SOURCE_KIND_AGENT_CARD,
            "title": spec.title,
            "summary": spec.summary,
        }
        return _open(snapshot, lambda answer: card_settlement(spec, answer))
    except Exception:  # noqa: BLE001 -- 镜像失败不影响提问卡
        logger.exception("card mirror open_card failed")
        return CardMirror()
