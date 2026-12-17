"""subagent_tool 的实例管理动作（list / reset）与统一错误信封。

这些动作不派生子图，只读写 ``SubagentStore``；从执行主流程里拆出来，
让 ``delegate.py`` 只负责 run 请求的解析与资源准备。
"""

from __future__ import annotations

import json
import logging
from typing import Any

from app.agent.subagent_runtime import registry
from app.agent.subagent_store import SubagentStore
from app.tools.delegate_constants import SUBAGENT_ACTION_LIST, SUBAGENT_ACTION_RESET

logger = logging.getLogger(__name__)


def subagent_error(code: str, message: str) -> str:
    """序列化子代理工具的结构化错误。

    Args:
        code: 稳定错误码，供主 Agent 分流。
        message: 面向主 Agent 的中文说明。

    Returns:
        ``{"error": {"code", "message"}}`` 的 JSON 文本。
    """
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


async def list_instances(store: SubagentStore, parent_thread_id: str, *, catalog: dict[str, Any] | None = None) -> str:
    """列出当前主对话下可复用的实例（``SubagentStore`` 里带 instance_id 的可写实例）及预设与档位。

    不包括已交付或运行中的一次性后台子代理（对话标签栏里那些）、``conversation(create)``
    建的普通对话和 agent mesh 对话：它们分别以本轮送达的 worker 结论和 conversation 工具为准。

    Args:
        store: 子代理实例存储。
        parent_thread_id: 主对话 ID。
        catalog: 预设默认值与各档位解析到的模型（``delegate_overrides.preset_catalog``），原样并入结果。

    Returns:
        成功时为 ``{"ok", "action", "instances", "presets"?, "tiers"?}``；存储异常时为错误信封。
    """
    try:
        instances = await store.list(parent_thread_id)
    except Exception as error:
        logger.exception("Failed to list reusable subagents")
        return subagent_error("instance_store_failed", str(error))
    return json.dumps(
        {"ok": True, "action": SUBAGENT_ACTION_LIST, "instances": instances, **(catalog or {})},
        ensure_ascii=False,
    )


async def reset_instance(
    store: SubagentStore,
    *,
    parent_thread_id: str,
    name: str,
    instance_id: str,
    instance_thread_id: str = "",
) -> str:
    """清空指定实例的记忆；交付后留在内存里的续跑模板与报告账本一并丢弃。

    Args:
        store: 子代理实例存储。
        parent_thread_id: 主对话 ID。
        name: 子代理类型名，原样回显。
        instance_id: 已规范化（去空白、非空）的实例 ID。
        instance_thread_id: 实例线程；给了就丢弃它的空闲续跑模板。

    Returns:
        成功时为重置后的实例信息；存储异常时为错误信封。
    """
    if instance_thread_id:
        registry.drop_instance(parent_thread_id, instance_thread_id)
    try:
        instance = await store.reset(parent_thread_id=parent_thread_id, instance_id=instance_id)
    except Exception as error:
        return subagent_error("instance_reset_failed", str(error))
    return json.dumps(
        {
            "ok": True,
            "action": SUBAGENT_ACTION_RESET,
            "name": name,
            "instance_id": instance_id,
            "instance": instance,
        },
        ensure_ascii=False,
    )
