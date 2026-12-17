"""Me 形态的看图工具：没有后端 vision 路由别名，图像分析槽没设时不发请求。

否则请求打到模型中心一个不存在的模型，失败后用量里还会记一条「vision 已删除 · 失败」。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.model_slots import SLOT_VISION
from app.flavor import is_me_build

ME_NO_VISION_MODEL_MESSAGE = (
    "Vision model unavailable: no image analysis model is set. Tell the user they can choose one under "
    "Settings > Models > Image analysis, or switch the conversation to a model that can see images."
)


def me_vision_unset(metadata: Mapping[str, Any]) -> bool:
    """Me 形态且 vision 槽没设（或为空）。"""
    return is_me_build() and not (metadata.get("model_config") or {}).get(SLOT_VISION)
