"""``dispatch``：业务代码发自定义事件的唯一入口，取代 ``adispatch_custom_event``（阶段2 对齐稿 §4.2、D5）。

- 签名对齐 ``adispatch_custom_event`` 去掉 ``config``：所属 run、节点、工具调用都从 ContextVar 取，
  不再靠透传 config 延续回调链；
- 失败静默、只记日志（同现有 ``emit_custom_event``）；``warn=True`` 时记 warning，用于前端要据此写回
  持久历史的帧；
- ``strict=True`` 给「先发卡片再等回答」的调用点（审批、提问、画布 RPC）：发不出去就抛，调用方立刻收尾，
  不白等到超时。没有出口（含未给 sink 的 detached scope）按 ``NoEventTargetError`` 抛，对应 LC 没有父 run 时的报错；
- ``name`` 必须来自 ``eventbus/names.py``，门禁禁止裸字面量（2-7）。
- 没有出口时（不在任何 run 里、后台任务、未给 sink 的 detached scope）非 strict 的事件直接丢弃。

保留 ``async``：调用点和测试打桩都按 awaitable 写，改成同步要动全部调用点却没有收益。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from app.agent.eventbus.constants import KIND_CUSTOM
from app.agent.eventbus.scope import emit, has_target

logger = logging.getLogger(__name__)


class NoEventTargetError(RuntimeError):
    """``strict`` 派发时当前没有活着的事件出口。"""


async def dispatch(
    name: str,
    data: Mapping[str, Any] | None = None,
    *,
    warn: bool = False,
    strict: bool = False,
) -> None:
    try:
        if strict and not has_target():
            raise NoEventTargetError(name)
        emit(KIND_CUSTOM, name, data=data)
    except Exception:
        if strict:
            raise
        logger.log(logging.WARNING if warn else logging.DEBUG, "Failed to dispatch %s", name, exc_info=True)
