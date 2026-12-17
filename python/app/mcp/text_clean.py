"""服务器自报文本（描述、title、instructions、备注）的清洗：去控制字符与零宽字符、截断。

这些文本是不可信内容（设计 §10.8），进模型或回宿主前都先过这里。
"""

from __future__ import annotations

import re

#: C0 / C1 控制字符（保留 \t \n）、零宽字符、双向文本控制符、BOM。
_UNSAFE_CHARS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]")
_ELLIPSIS = "…"


def clean_text(value: object, max_chars: int, *, single_line: bool = False) -> str:
    """去掉不安全字符并截断到 *max_chars*（含省略号）；非字符串返回空串。"""
    if not isinstance(value, str):
        return ""
    text = _UNSAFE_CHARS.sub("", value)
    if single_line:
        text = " ".join(text.split())
    text = text.strip()
    if len(text) <= max_chars:
        return text
    return text[: max(0, max_chars - len(_ELLIPSIS))].rstrip() + _ELLIPSIS
