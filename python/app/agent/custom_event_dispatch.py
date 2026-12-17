"""通用 custom event 派发：可观测性事件失败静默，不能影响主对话流。

阶段2 起只是 ``eventbus.dispatch`` 的薄包装，名字保留给现有调用方和测试打桩。``config`` 自 2-7 删掉 LC
回落后不再使用，形参暂留，和节点 / 工具层的 config 透传一起清理（不改调用方签名）。
"""

from __future__ import annotations

import logging
from typing import Any

from app.agent.eventbus.dispatch import dispatch

logger = logging.getLogger(__name__)


async def emit_custom_event(name: str, payload: dict[str, Any], config: Any, *, warn: bool = False) -> None:
    """派发一帧自定义事件；失败只记 debug。

    *warn* 用于前端要据此写回持久历史的帧（如 ``skill_result_withheld``）：派发失败时记 warning，便于排查。
    """
    try:
        await dispatch(name, payload, warn=warn)
    except Exception:
        logger.log(logging.WARNING if warn else logging.DEBUG, "Failed to dispatch %s", name, exc_info=True)
