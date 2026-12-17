"""模型图片通道的格式白名单与降级文案（单一来源）。

Anthropic / OpenAI 的 image block 只接受 png / jpeg / gif / webp。其它格式（svg、未转码成功的
bmp 等）一律不产出 image block，改为文本说明。

三端各定义一份，值必须一致，由 `src/components/Chat/modelImageMedia.test.ts` 跨端锁定：
- Python：本文件 `MODEL_IMAGE_MEDIA_TYPES`
- TS：`src/components/Chat/modelImageMedia.ts` 的 `MODEL_IMAGE_MEDIA_TYPES`
- Rust：`src-tauri/src/commands/file_manager/manifest.rs` 的 `MODEL_IMAGE_MEDIA_TYPES`
"""

from __future__ import annotations

MODEL_IMAGE_MEDIA_TYPES: frozenset[str] = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp"})

#: 常见的非标准写法 → 标准 media type（历史消息里前端曾按扩展名拼出 `image/jpg`）。
MEDIA_TYPE_ALIASES: dict[str, str] = {"image/jpg": "image/jpeg"}

#: 远程 URL 只能靠扩展名判断格式；不在表里的一律不当图片发。
MODEL_IMAGE_MEDIA_TYPE_BY_EXT: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}

SVG_FILE_EXTENSION = ".svg"
SVG_MEDIA_TYPE = "image/svg+xml"

#: view_image / analyze_image / 附件降级遇到 SVG 时给模型的提示。
VIEW_IMAGE_SVG_HINT = 'SVG 是矢量文本格式，请用 text_file(action="read") 读取'

#: 附件没能作为图片发送时，在原位置给模型的文本说明。
UNSUPPORTED_IMAGE_NOTE_TEMPLATE = "[附件 {name} 未作为图片发送] 路径：{path}。{reason}"
UNSUPPORTED_IMAGE_REASON = "模型图片只接受 png / jpeg / gif / webp，该文件未能转换。"

#: 图片完好、只因超出图片总量上限没有发送时，在原位置留的中性占位（不加系统前缀：它落在 body 内）。
IMAGE_NOT_SENT_NOTE_TEMPLATE = "[Image not sent: {name} — {reason}]"
IMAGE_OVER_MESSAGE_LIMIT_REASON = "exceeds the per-message image size limit"
#: 跨轮总额用完后，更早历史轮的图片不再发送时的原因。
IMAGE_OVER_REQUEST_LIMIT_REASON = "earlier-turn image dropped to keep the request within the total image size limit"
#: 跨轮总额用完后，更早的工具截图回放（view_image / 截图 / 生图自动附图）不再发送时的原因。
IMAGE_REPLAY_OVER_REQUEST_LIMIT_REASON = (
    "earlier tool screenshot dropped to keep the request within the total image size limit"
)
#: 回放决定里的截图路径落在宿主下发的合法根之外（Q161⑧ 路径守卫拒绝）时的原因；不读盘、不占总额。
IMAGE_REPLAY_OUTSIDE_SCOPE_REASON = "tool screenshot path is outside the allowed image directories"
#: 当前轮有图片被跳过时，接在最后一张图片之后的汇总（历史轮只留原位占位，不重复汇总）。
IMAGE_OVER_LIMIT_SUMMARY_TEMPLATE = (
    "{count} image(s) in this message were not sent because the total image size limit was exceeded"
)
