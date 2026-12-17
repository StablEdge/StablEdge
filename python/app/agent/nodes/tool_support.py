"""模型声明不支持工具时按纯对话发（P-038）。

有的模型（小参数蒸馏模型等）上游不接受 ``tools``，带上就 400。判断只看能力声明，不认模型名：
能力档案里 ``supports_tools`` 为 False，或档案带的目录能力 ``capabilities.tools`` 为 False。
没声明、档案取不到都按支持处理，照旧绑定工具。
"""

from __future__ import annotations

import logging
from typing import Any

from app.llm.core.catalog import TOOLS_FIELD
from app.llm.model_catalog import PROFILE_SUPPORTS_TOOLS

logger = logging.getLogger(__name__)

#: DAB 档案里原样带着目录项的 ``capabilities``。
PROFILE_CAPABILITIES = "capabilities"

#: 已经告警过的模型；同一进程每个模型只记一次，免得每轮刷屏。
_warned: set[str] = set()


def profile_accepts_tools(profile: Any) -> bool:
    """档案没有明确声明不支持工具就算支持。"""
    if not isinstance(profile, dict):
        return True
    if profile.get(PROFILE_SUPPORTS_TOOLS) is False:
        return False
    caps = profile.get(PROFILE_CAPABILITIES)
    return not (isinstance(caps, dict) and caps.get(TOOLS_FIELD) is False)


async def model_accepts_tools(engine: Any, model_key: str) -> bool:
    """查 *model_key* 的能力档案；取不到时按支持处理。声明不支持时记一次 warning。"""
    try:
        profile = await engine.get_model_profile(model_key)
    except Exception:
        logger.debug("model profile lookup failed for %s", model_key, exc_info=True)
        return True
    if profile_accepts_tools(profile):
        return True
    if model_key not in _warned:
        _warned.add(model_key)
        logger.warning("model %s declares no tool support; sending plain chat without tools", model_key)
    return False
