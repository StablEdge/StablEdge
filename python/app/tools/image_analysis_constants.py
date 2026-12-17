"""`analyze_image` / `analyze_images` 工具契约常量。"""

from __future__ import annotations

#: tool_node 注入工具运行 metadata 的键，取值来自本轮 state 的同名字段。
MODEL_SUPPORTS_VISION_METADATA_KEY = "model_supports_vision"

#: 多模态主模型调用 analyze_image(s) 时的错误码：能力画像拉取失败时工具面会临时换成
#: analyze_image(s)，执行时兜底拦下，避免多花一次 vision 调用。
ANALYZE_IMAGE_USE_VIEW_IMAGE = "analyze_image_use_view_image"
ANALYZE_IMAGE_USE_VIEW_IMAGE_MESSAGE = "当前模型可直接看图，请改用 view_image"
