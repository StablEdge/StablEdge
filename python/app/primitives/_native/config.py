"""调用 config：类型、环境 config（ContextVar）与补全规则（复刻 langchain_core 1.7 的 ``ensure_config``）。

工具运行时把 config 设进 ``current_tool_config``，工具内部无参调用 ``ensure_config()`` 就能拿到调用方的
metadata / configurable（``mcp_adapter``、``office_docx.approval`` 依赖这一点）。
``current_tool_config`` 不沿用 LC 的变量名：阶段2 门禁 G2-3 按旧名拦 LC 回调上下文；0.4.7 config 改读 RunContext 时删。
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import Context, ContextVar, copy_context
from typing import Any

from typing_extensions import TypedDict

from .constants import (
    CONFIG_KEYS,
    CONFIGURABLE_TO_METADATA_KEYS,
    COPIABLE_CONFIG_KEYS,
    DEFAULT_RECURSION_LIMIT,
)


class RunnableConfig(TypedDict, total=False):
    tags: list[str]
    metadata: dict[str, Any]
    callbacks: Any
    run_name: str
    max_concurrency: int | None
    recursion_limit: int
    configurable: dict[str, Any]
    run_id: uuid.UUID | None


#: 当前调用链的环境 config；在复制出来的 context 里设置，不外泄到调用方。
current_tool_config: ContextVar[RunnableConfig | None] = ContextVar("current_tool_config", default=None)


def _copied(config: Any, *, only_known: bool) -> dict[str, Any]:
    return {
        k: v.copy() if k in COPIABLE_CONFIG_KEYS else v
        for k, v in config.items()
        if v is not None and (not only_known or k in CONFIG_KEYS)
    }


def ensure_config(config: RunnableConfig | None = None) -> RunnableConfig:
    """补默认值，合并环境 config 与显式 config；显式 config 里的未知键挪进 ``configurable``。"""
    empty = RunnableConfig(
        tags=[], metadata={}, callbacks=None, recursion_limit=DEFAULT_RECURSION_LIMIT, configurable={}
    )
    if ambient := current_tool_config.get():
        empty.update(_copied(ambient, only_known=False))  # type: ignore[typeddict-item]
    if config is not None:
        empty.update(_copied(config, only_known=True))  # type: ignore[typeddict-item]
        for k, v in config.items():
            if k not in CONFIG_KEYS and v is not None:
                empty["configurable"][k] = v
    for key in CONFIGURABLE_TO_METADATA_KEYS:
        value = empty.get("configurable", {}).get(key)
        if isinstance(value, str) and key not in empty["metadata"]:
            empty["metadata"][key] = value
    return empty


def child_config(config: RunnableConfig) -> RunnableConfig:
    """下一层调用看到的 config：浅拷贝，去掉只属于本次调用的 ``run_name`` / ``run_id``。"""
    child = config.copy()
    child.pop("run_name", None)
    child.pop("run_id", None)
    return child


@contextmanager
def config_context(config: RunnableConfig) -> Iterator[Context]:
    """复制当前 context 并在副本里设好环境 config；调用方用 ``ctx.run`` 或 ``create_task(..., context=ctx)`` 跑。"""
    ctx = copy_context()
    token = ctx.run(current_tool_config.set, config)
    try:
        yield ctx
    finally:
        ctx.run(current_tool_config.reset, token)
