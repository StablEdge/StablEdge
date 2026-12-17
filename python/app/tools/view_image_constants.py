"""`view_image` 工具契约常量（单一来源，供 mode_policy / tool_node / prompt 引用）。

独立成模块是为了让 `app.agent.services.mode_policy` 不必导入工具实现本体
（那会把 langchain tool 装饰链拖进策略层）。
"""

from __future__ import annotations

VIEW_IMAGE_TOOL_NAME = "view_image"

#: 单次 `view_image` / 单轮自动注入允许的最大图片张数。整批 base64 预算
#: （`TOTAL_IMAGE_BUDGET`）仍然独立生效，这里是对"张数"的硬上限，避免模型一次
#: 传几十张路径把一轮上下文撑爆。
MAX_IMAGES_PER_INJECTION = 8

#: 可注入的图片扩展名（与 `image_payload_store` 能解码的格式一致）。
IMAGE_FILE_EXTENSIONS: frozenset[str] = frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"})

#: `view_image` 接受了至少一张图片时输出的开头；重放历史时据此判断当时附过图。
VIEW_IMAGE_ACCEPTED_PREFIX = "已请求查看 "

#: 图片落在宿主下发的合法根（工作区 / 对话目录 / 工作树）之外：校验阶段就拒，注入阶段同一句。
VIEW_IMAGE_OUTSIDE_SCOPE_HINT = "不在工作区或对话目录内，请先复制到工作区再看"

#: 自动注入 HumanMessage 的标记键（`additional_kwargs`），供 compact / 去重识别。
AUTO_IMAGE_INJECTION_KEY = "auto_image_injection"
