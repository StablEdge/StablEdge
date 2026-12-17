"""browser 工具的 sidecar 侧常量。"""

# get_text 交给模型的软上限（字符）。和宿主硬上限分两层：
# - 宿主 `src-tauri/src/agent_browser/mod.rs::DOM_RESULT_MAX_CHARS`（16_000）是所有 DOM 动作
#   （text / js / 用户页读取）的硬上限，防止超大页面撑爆通道；
# - 这里有意设得更低，只限制 get_text 交给模型的文本量来省 token，超出部分附截断提示。
# 必须 ≤ 宿主硬上限，否则这层不起作用（见 test_browser_constants_parity.py）。调高须维护者单独拍板。
BROWSER_GET_TEXT_MODEL_MAX_CHARS = 8_000

# 整个 browser 调用失败时回执的前缀，中文原句接在后面（如 `Error: 打开失败: …`）。前端工具卡
# （`src/features/chat/tool-output/constants.ts::TOOL_ERROR_PREFIX`）和执行层都按 `Error` 开头判失败，
# 不带它工具卡会把失败显示成成功（见 test_tool_output_display_parity.py）。用户标签的宿主错误码原样透传，不加。
BROWSER_FAILURE_PREFIX = "Error: "


def truncate_get_text_for_model(text: str) -> str:
    """按软上限截断 get_text 结果；超出时附带原始总字符数的截断提示。"""
    if len(text) > BROWSER_GET_TEXT_MODEL_MAX_CHARS:
        return text[:BROWSER_GET_TEXT_MODEL_MAX_CHARS] + f"\n... [截断，共 {len(text)} 字符]"
    return text
