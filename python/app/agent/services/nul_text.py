"""去掉文本里的 NUL（U+0000）。

读文本文件、终端输出、用户粘贴偶尔夹带 NUL；原样发给上游时 PostgreSQL jsonb 拒收，录制写库失败，
而这条对话之后每一轮都带着同一段历史，会一直失败。工具结果进事件流 / 落库 / 模型上下文、
历史回放进模型上下文之前都在这里剥掉。
"""

from __future__ import annotations

NUL_CHAR = "\x00"
#: 展示给模型时代替 NUL 的字符（U+FFFD）：占位不删，行内位置与行号不变。
NUL_DISPLAY_REPLACEMENT = "\ufffd"


def strip_nul(text: str) -> str:
    """返回去掉所有 NUL 的文本；不含 NUL 时原样返回同一个对象。"""
    return text.replace(NUL_CHAR, "") if NUL_CHAR in text else text


def mask_nul(text: str) -> str:
    """把 NUL 换成 :data:`NUL_DISPLAY_REPLACEMENT`，只用于展示；写回文件的内容绝不能经过这里。"""
    return text.replace(NUL_CHAR, NUL_DISPLAY_REPLACEMENT) if NUL_CHAR in text else text
