"""从 RunnableConfig 读运行身份（两种引擎共用）。

LangGraph 在图入口把 ``configurable.thread_id`` 抄进 ``metadata``（``_PROPAGATE_TO_METADATA``），
所以节点和工具一直从 ``metadata`` 读；自研执行器也照做，但任何一处重建 config 都可能丢掉 metadata 里
的副本，读取方统一用这里回落到 ``configurable``，不依赖抄写这一步。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from app.agent.runtime.constants import CONFIG_KEY_CONFIGURABLE, CONFIG_KEY_METADATA, CONFIGURABLE_THREAD_ID

METADATA_PARENT_THREAD_ID: Final = "parent_thread_id"


def _section(config: Mapping[str, Any] | None, key: str) -> Mapping[str, Any]:
    if not isinstance(config, Mapping):
        return {}
    value = config.get(key)
    return value if isinstance(value, Mapping) else {}


def configurable_thread_id(config: Mapping[str, Any] | None) -> str:
    """``config["configurable"]["thread_id"]``；缺失或形状不对时返回空串。"""
    return str(_section(config, CONFIG_KEY_CONFIGURABLE).get(CONFIGURABLE_THREAD_ID) or "")


def owner_thread_id(config: Mapping[str, Any] | None) -> str:
    """本次运行归属的会话：``metadata.parent_thread_id`` → ``metadata.thread_id`` → ``configurable.thread_id``。

    子代理 / fork 的 metadata 带 ``parent_thread_id``，取到的是父会话；都缺时返回空串。
    """
    metadata = _section(config, CONFIG_KEY_METADATA)
    return str(
        metadata.get(METADATA_PARENT_THREAD_ID)
        or metadata.get(CONFIGURABLE_THREAD_ID)
        or configurable_thread_id(config)
        or ""
    )
