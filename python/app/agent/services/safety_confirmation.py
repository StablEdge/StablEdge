"""本轮是否弹安全确认卡：对话窗口的覆盖与全局设置。

tool 节点组装运行时 metadata 时调用；子代理的 state 不带覆盖，从父级 metadata 继承。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.config import config as app_config

SAFETY_OVERRIDE_METADATA_KEY = "safety_confirmation_override"


def thread_safety_override(state: Mapping[str, Any], inherited: Mapping[str, Any]) -> bool | None:
    """对话窗口对安全确认的覆盖。子代理的 state 不带它，从父级运行时 metadata 继承。"""
    override = state.get("safety_confirmation_override")
    if override is None:
        override = inherited.get(SAFETY_OVERRIDE_METADATA_KEY)
    return None if override is None else bool(override)


def resolve_safety_confirmation(override: bool | None) -> bool:
    """本轮是否弹安全确认卡：对话窗口的覆盖优先，未覆盖时沿用全局设置。"""
    if override is None:
        return bool(app_config.agent_safety_confirmation_enabled)
    return override
