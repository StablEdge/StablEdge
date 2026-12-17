"""轮内派生、可能活过本轮的后台任务用的上下文：脱开本轮的事件总线和本轮运行期句柄（I7）。

轮内 ``create_task`` 默认复制当前 context：事件总线的出口与 run 栈、环境 config（``current_tool_config``）
都跟着进了任务。本轮结束后任务再发事件，就会堆进没人消费的出口；总线那一侧由 ``detach_context`` 脱开，
这里再把环境 config 里的回调与本轮运行期句柄去掉。

只去掉回调与本轮运行期句柄；metadata / tags / 其余 configurable 照旧继承，后台子图看到的
metadata 与原来一致。业务 contextvar（thread、工作区范围、无人值守档等）原样保留。
"""

from __future__ import annotations

import asyncio
import contextvars
from collections.abc import Coroutine
from typing import Any, TypeVar, cast

# RUNTIME_KEY_PREFIXES：执行器写进 configurable 的本轮运行期句柄（自研执行器的 ``__se_runtime_*``；
# ``__pregel_*`` 是旧引擎的，留着一并滤掉），过了本轮就失效。
from app.agent.runtime.constants import RUNTIME_KEY_PREFIXES
from app.primitives.config import RunnableConfig, current_tool_config

T = TypeVar("T")

CALLBACKS_KEY = "callbacks"
CONFIGURABLE_KEY = "configurable"


def strip_callbacks(config: RunnableConfig) -> RunnableConfig:
    """去掉回调的浅拷贝：本轮结束后还会拿来调模型 / 工具的 config 用它。"""
    return cast(RunnableConfig, {key: value for key, value in config.items() if key != CALLBACKS_KEY})


def _detached_config(config: RunnableConfig) -> RunnableConfig:
    detached = strip_callbacks(config)
    configurable = detached.get(CONFIGURABLE_KEY)
    if configurable:
        detached[CONFIGURABLE_KEY] = {
            key: value for key, value in configurable.items() if not str(key).startswith(RUNTIME_KEY_PREFIXES)
        }
    return detached


def _detach_current() -> None:
    config = current_tool_config.get()
    if config is not None:
        current_tool_config.set(_detached_config(config))
    from app.agent.eventbus.scope import detach_context  # I7：脱开本轮总线；懒导入，模块级不依赖 eventbus

    detach_context()


def detached_context(base: contextvars.Context | None = None) -> contextvars.Context:
    """复制 *base*（缺省为当前 context），在副本里去掉本轮回调；*base* 本身不变。"""
    context = base.copy() if base is not None else contextvars.copy_context()
    context.run(_detach_current)
    return context


def spawn_detached(
    coro: Coroutine[Any, Any, T],
    *,
    name: str | None = None,
    context: contextvars.Context | None = None,
) -> asyncio.Task[T]:
    """在脱开本轮回调的 context 里起任务；*context* 给定时以它为底（如派发时存下的请求上下文）。

    没有运行中的事件循环时抛 ``RuntimeError``，与 ``asyncio.create_task`` 一致。
    """
    return asyncio.get_running_loop().create_task(coro, name=name, context=detached_context(context))


__all__ = ["detached_context", "spawn_detached", "strip_callbacks"]
