"""注入前的静态校验：不读图就能判定的失败（不存在 / 根外 / SVG / 非图片格式）。

根外必须在这里单独判出来：``resolve_image_data_url`` 对根外路径也只返回 None，
留到那一步就和「压缩后仍超单图预算」混成一类，模型拿到的原因是错的。
"""

from __future__ import annotations

import os

from app.agent.services.image_injection_constants import (
    STATUS_NOT_A_FILE,
    STATUS_NOT_AN_IMAGE,
    STATUS_OUTSIDE_SCOPE,
    STATUS_VECTOR_TEXT,
)
from app.api.agent.image_path_guard import image_path_in_scope
from app.api.agent.image_payload_blocks import is_svg_path
from app.tools.view_image_constants import IMAGE_FILE_EXTENSIONS


def precheck_status(path: str) -> str | None:
    """返回失败状态；能进入读图 / 压缩这一步时返回 None。"""
    if not os.path.isfile(path):
        return STATUS_NOT_A_FILE
    if not image_path_in_scope(path):
        return STATUS_OUTSIDE_SCOPE
    if is_svg_path(path):
        return STATUS_VECTOR_TEXT
    if os.path.splitext(path)[1].lower() not in IMAGE_FILE_EXTENSIONS:
        return STATUS_NOT_AN_IMAGE
    return None


__all__ = ["precheck_status"]
