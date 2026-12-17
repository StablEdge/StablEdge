"""system 里的当前模型段：只写模型名与上下文长度，取自 DAB 下发的 model profile，在本地拼接。

不再使用 profile 的 ``system_prompt`` 字段（DAB 拼好的中文能力摘要）：能力由工具面与请求体决定，
名字和窗口才是模型被问到"你是什么模型"时需要的事实。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

CURRENT_MODEL_TAG = "current_model"
#: profile 里的显示名、上下文窗口字段（DAB ``build_model_profile``）；窗口缺省时退到 capabilities 里的同义字段。
PROFILE_DISPLAY_NAME_KEY = "display_name"
PROFILE_CONTEXT_WINDOW_KEY = "context_window"
PROFILE_CAPABILITIES_KEY = "capabilities"
CAPABILITY_CONTEXT_WINDOW_KEY = "context_window_tokens"

_NAME_LINE = "Model: {name}."
_WINDOW_LINE = "Context window: about {tokens:,} tokens."


def _context_window(profile: Mapping[str, Any]) -> int | None:
    capabilities = profile.get(PROFILE_CAPABILITIES_KEY)
    fallback = capabilities.get(CAPABILITY_CONTEXT_WINDOW_KEY) if isinstance(capabilities, Mapping) else None
    value = profile.get(PROFILE_CONTEXT_WINDOW_KEY) or fallback
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


def current_model_block(profile: Mapping[str, Any] | None) -> str:
    """名字与窗口缺哪项就省哪项，两项都没有时返回空串。"""
    profile = profile or {}
    name = str(profile.get(PROFILE_DISPLAY_NAME_KEY) or "").strip()
    tokens = _context_window(profile)
    parts = []
    if name:
        parts.append(_NAME_LINE.format(name=name))
    if tokens is not None:
        parts.append(_WINDOW_LINE.format(tokens=tokens))
    if not parts:
        return ""
    return f"<{CURRENT_MODEL_TAG}>\n{' '.join(parts)}\n</{CURRENT_MODEL_TAG}>"
