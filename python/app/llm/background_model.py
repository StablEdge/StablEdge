"""后台辅助调用（准入研判、转发摘要）用哪个模型。

聊天请求自带 ``model_config``，后台调用没有，只能读全局指派的 ``agent`` 槽；用户把 Agent
模型设为「自动」或从未设置时这个槽为空，研判和摘要就会因为「没有模型」直接失败。这里按
「agent 槽 → 前端推送的兜底链第一项 → 当前账号可用清单第一项」依次兜底，都取不到才返回空串，
由调用方按各自的「无模型」错误码处理。

依赖全部在函数内懒加载：本模块被路由文件在导入期引用，不能在模块级触发 IO 或重依赖。
"""

from __future__ import annotations

import logging

from app.llm.constants import (
    BACKGROUND_MODEL_SOURCE_AGENT_SLOT,
    BACKGROUND_MODEL_SOURCE_CATALOG,
    BACKGROUND_MODEL_SOURCE_FALLBACK_CHAIN,
)
from app.llm.model_key import require_concrete_model_key

logger = logging.getLogger(__name__)


def _concrete(value: object) -> str:
    """具体模型 key 原样（去空白）返回；空值、「自动」等非具体 key 视为没有。"""
    try:
        return require_concrete_model_key(value)
    except ValueError:
        return ""


def _agent_slot_key() -> str:
    from app.agent.model_slots import SLOT_AGENT
    from app.config import model_assignments

    return _concrete(model_assignments.get_snapshot().get(SLOT_AGENT))


def _fallback_chain_key() -> str:
    from app.agent.model_failover import fallback_chain_store

    for key in fallback_chain_store.get():
        concrete = _concrete(key)
        if concrete:
            return concrete
    return ""


async def _catalog_key() -> str:
    from app.llm.model_catalog import enabled_models

    for model in await enabled_models():
        concrete = _concrete(model.key) if model.chat_capable else ""  # P-034：声明不能对话的跳过
        if concrete:
            return concrete
    return ""


async def resolve_background_model_key() -> str:
    """后台辅助调用的模型 key。

    用途：准入研判、转发摘要这类不带 ``model_config`` 的后台调用选模型。
    返回：依次取 agent 槽、兜底链第一项、可用清单第一项；都没有时返回空串。
    边界：只有清单这一步会发网络请求（经 DAB，失败回落空列表），前两步命中时不联网。
    是 async 函数，因为可用清单只能异步获取。
    """
    key = _agent_slot_key()
    source = BACKGROUND_MODEL_SOURCE_AGENT_SLOT
    if not key:
        key = _fallback_chain_key()
        source = BACKGROUND_MODEL_SOURCE_FALLBACK_CHAIN
    if not key:
        key = await _catalog_key()
        source = BACKGROUND_MODEL_SOURCE_CATALOG
    if key and source != BACKGROUND_MODEL_SOURCE_AGENT_SLOT:
        logger.info("background model resolved from %s", source)
    return key
