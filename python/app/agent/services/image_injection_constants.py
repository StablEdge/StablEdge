"""`image_injection` 的逐项状态与失败文案（单一来源）。"""

from __future__ import annotations

from app.api.agent.image_media_constants import UNSUPPORTED_IMAGE_REASON, VIEW_IMAGE_SVG_HINT
from app.api.agent.image_path_guard import SKIP_OUTSIDE_SCOPE
from app.tools.view_image_constants import MAX_IMAGES_PER_INJECTION, VIEW_IMAGE_OUTSIDE_SCOPE_HINT

STATUS_INJECTED = "injected"
STATUS_NOT_A_FILE = "not_a_file"
#: 文件存在，但落在宿主下发的合法图片根之外（`image_path_guard`）。
STATUS_OUTSIDE_SCOPE = SKIP_OUTSIDE_SCOPE
STATUS_NOT_AN_IMAGE = "not_an_image"
#: SVG 是矢量文本，不进图片通道，降级为文本说明。
STATUS_VECTOR_TEXT = "vector_text"
#: 编码结果不在 `MODEL_IMAGE_MEDIA_TYPES` 内（如无 PIL 时的 bmp），不产出 image block。
STATUS_UNSUPPORTED_FORMAT = "unsupported_format"
STATUS_OVER_BUDGET = "over_budget"
STATUS_BATCH_BUDGET = "batch_budget_exhausted"
STATUS_LIMIT = "count_limit"

#: 附图决定在 ``tool_result_reminder`` 帧上的字段名，也是回放时 tool 历史项 / ToolMessage
#: ``additional_kwargs`` 的键（不进 wire）。值见 :data:`META_TEXT_KEY` / :data:`META_PATHS_KEY`。
IMAGE_INJECTION_META_KEY = "image_injection"
META_TEXT_KEY = "text"
META_PATHS_KEY = "paths"
#: 回放按落库路径取不到当时的图片缓存（缓存被清 / 当时未下发 scope）时的日志标签。
IMAGE_REPLAY_CACHE_MISS = "IMAGE_REPLAY_CACHE_MISS"

#: 附图消息的文字索引开头。一张都没附上时也要发一条纯文字说明：静默跳过会让模型以为
#: 图片还在路上，反复调 view_image 或结束回合等待。
INJECTED_HEADING = "[系统自动附图] 以下 {count} 张图片来自{source}，按顺序对应，直接观察即可，不必再读图："
NONE_INJECTED_HEADING = "[系统自动附图] 来自{source}的图片一张都没有附上，不会再有图片到来，请按下列原因处理后继续："

FAILURE_TEXT: dict[str, str] = {
    STATUS_NOT_A_FILE: "文件不存在或不可读",
    STATUS_OUTSIDE_SCOPE: VIEW_IMAGE_OUTSIDE_SCOPE_HINT,
    STATUS_NOT_AN_IMAGE: "不是受支持的图片格式",
    STATUS_VECTOR_TEXT: VIEW_IMAGE_SVG_HINT,
    STATUS_UNSUPPORTED_FORMAT: UNSUPPORTED_IMAGE_REASON,
    STATUS_OVER_BUDGET: "图片过大，压缩后仍超过单图预算",
    STATUS_BATCH_BUDGET: "本批图片总量已达上限，未附上",
    STATUS_LIMIT: f"超过单次 {MAX_IMAGES_PER_INJECTION} 张上限，未附上",
}
