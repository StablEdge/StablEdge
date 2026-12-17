"""subagent_tool 的独立辅助：子代理浏览器收尾、子代理模型图片能力判定。"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from app.config import config
from app.security_proxy import RustSecurityProxy

logger = logging.getLogger(__name__)

_pending_discards: set[asyncio.Task] = set()


async def _discard_browser_scope(scope: str) -> None:
    """关掉该 scope 的浏览器并删掉它的 profile 目录。

    子代理没用过浏览器时是空操作。收尾失败只记日志：子代理的结论已经拿到了，不该
    因为清理失败而丢掉；真漏下来也还有空闲回收和启动清扫两道兜底。
    """
    try:
        await RustSecurityProxy(config.rust_security_url).browser_tool_close(thread_id=scope, discard_profile=True)
    except Exception as error:
        logger.warning("Subagent browser teardown failed: %s", error)


def discard_forgotten_scope(idle: Any, operable_capability: str) -> None:
    """空闲实例被回收（过期或丢弃）时，只读实例的浏览器 scope 不会再被复用，后台关掉。"""
    spec = getattr(getattr(idle, "template", None), "spec", None)
    if getattr(spec, "capability", operable_capability) == operable_capability:
        return
    try:
        task = asyncio.get_running_loop().create_task(_discard_browser_scope(idle.instance_thread_id))
    except RuntimeError:
        return
    _pending_discards.add(task)
    task.add_done_callback(_pending_discards.discard)


async def _resolve_subagent_vision(model_key: str) -> bool:
    """子代理模型的图片能力（与主图同一判定源）；profile 拉取失败保守视为不支持。

    延迟导入：`app.api.agent.message_builder` 依赖 deps → tools 链，模块级导入会成环。
    """
    from app.api.agent.message_builder import resolve_model_vision_support

    try:
        supports, _profile = await resolve_model_vision_support(model_key)
    except Exception:
        logger.warning("Subagent vision capability lookup failed for %s", model_key, exc_info=True)
        return False
    return supports
