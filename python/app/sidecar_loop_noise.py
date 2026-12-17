"""把 Windows 上「对端先断开」的 asyncio 回调异常降成 DEBUG，不再按 ERROR 带整段 traceback 打进 sidecar.log。

背景（Me 0.4.6 实测，sidecar-me933.log）：宿主的 HTTP 客户端复用完连接后直接关掉，Proactor 事件循环在
`_ProactorBasePipeTransport._call_connection_lost` 里对已断开的 socket 再做 shutdown，抛
`ConnectionResetError: [WinError 10054]`。连接本来就要关、请求早已正常返回，这条 ERROR 只是噪音，
却会让用户和诊断包以为 sidecar 出错。

只认这一种组合（连接重置 + 发生在 `_call_connection_lost` 回调里）；其他循环异常照旧交给原处理器。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

# 事件循环异常上下文里能定位到「关连接回调」的特征：handle 的 repr 带这个方法名。
CONNECTION_LOST_CALLBACK_MARKER = "_call_connection_lost"
_CONTEXT_EXCEPTION_KEY = "exception"
_CONTEXT_HANDLE_KEY = "handle"
_CONTEXT_MESSAGE_KEY = "message"

_logger = logging.getLogger(__name__)


def is_peer_reset_on_close(context: dict[str, Any]) -> bool:
    """是否是「关连接时对端已断开」这一种无害异常。"""
    if not isinstance(context.get(_CONTEXT_EXCEPTION_KEY), ConnectionResetError):
        return False
    where = f"{context.get(_CONTEXT_HANDLE_KEY)!r} {context.get(_CONTEXT_MESSAGE_KEY, '')}"
    return CONNECTION_LOST_CALLBACK_MARKER in where


def install_peer_reset_filter(loop: asyncio.AbstractEventLoop) -> None:
    """给 `loop` 装上过滤：无害的连接重置记 DEBUG，其余交给原处理器（没有就用循环默认处理）。"""
    previous = loop.get_exception_handler()

    def handler(current: asyncio.AbstractEventLoop, context: dict[str, Any]) -> None:
        if is_peer_reset_on_close(context):
            _logger.debug("peer closed connection before transport cleanup: %s", context.get(_CONTEXT_EXCEPTION_KEY))
            return
        if previous is not None:
            previous(current, context)
        else:
            current.default_exception_handler(context)

    loop.set_exception_handler(handler)
