"""tool_call 参数的"值缺失"兜底修复与结构完整性判断。

2026-10-26 Internal 实测：模型把单处修改的 ``new_text`` 写成空字符串时，``""``
在进入 sidecar 之前就丢了，收到的参数是 ``…"new_text": }``。这不是截断（全长只有
几百字符），但旧逻辑一律按截断原样重发、注入分块纠偏，形成跨轮次死循环。详见
``docs/fix&optimize/工具调用空字符串参数丢失导致死循环-2026-10-26.md``。

合法 JSON 里，字符串外的 ``:`` 后面紧跟（可隔空白）``}`` / ``]`` / ``,`` 不会出现，
所以只在这一处补 ``""`` 不会误改任何合法参数。修复逐片进行：补进去的 ``""`` 随
tool_call 增量一起下发，LangChain 聚合出的参数、前端展示与落库的参数都是修复后的。
"""

from __future__ import annotations

from dataclasses import dataclass, field

# 出现在 `:` 之后即说明值缺失的字符。
_MISSING_VALUE_TERMINATORS = frozenset("}],")
_OPENERS = frozenset("{[")
_CLOSERS = frozenset("}]")
_QUOTE = '"'
_BACKSLASH = "\\"
_COLON = ":"
_OBJECT_END = "}"
EMPTY_STRING_VALUE = '""'
# 记字段名只需要键本身；值可能是整段正文，只留开头这么多字符，避免逐片累积大字符串。
KEY_NAME_MAX_CHARS = 64


@dataclass(slots=True)
class ToolArgsScanner:
    """按片扫描 tool_call 参数：跟踪字符串 / 嵌套状态，并在值缺失处补 ``""``。"""

    in_string: bool = False
    escape: bool = False
    after_colon: bool = False
    depth: int = 0
    repaired: int = 0
    #: 被补值的字段名（按出现顺序、去重）；只记键名，不记任何值。
    repaired_fields: list[str] = field(default_factory=list)
    _string: list[str] = field(default_factory=list)
    _last_string: str = ""
    _key: str = ""

    def feed(self, fragment: str) -> str:
        """吃进一个参数片段，返回（必要时补过值的）片段。"""
        if self.in_string and not self.escape and _QUOTE not in fragment and _BACKSLASH not in fragment:
            # 大段正文都落在字符串里，整片跳过，避免逐字符扫描。
            self._remember(fragment)
            return fragment
        out: list[str] = []
        for ch in fragment:
            if self.in_string:
                if self.escape:
                    self.escape = False
                elif ch == _BACKSLASH:
                    self.escape = True
                elif ch == _QUOTE:
                    self.in_string = False
                    self._last_string = "".join(self._string)
                    out.append(ch)
                    continue
                self._remember(ch)
                out.append(ch)
                continue
            if self.after_colon and not ch.isspace():
                self.after_colon = False
                if ch in _MISSING_VALUE_TERMINATORS:
                    out.append(EMPTY_STRING_VALUE)
                    self.repaired += 1
                    if self._key and self._key not in self.repaired_fields:
                        self.repaired_fields.append(self._key)
            if ch == _QUOTE:
                self.in_string = True
                self._string = []
            elif ch == _COLON:
                self.after_colon = True
                self._key = self._last_string
            elif ch in _OPENERS:
                self.depth += 1
            elif ch in _CLOSERS:
                self.depth -= 1
            out.append(ch)
        return "".join(out)

    def _remember(self, text: str) -> None:
        room = KEY_NAME_MAX_CHARS - sum(len(part) for part in self._string)
        if room > 0:
            self._string.append(text[:room])

    def structurally_complete(self, text: str) -> bool:
        """已扫描的参数括号配平、不停在字符串里、以 ``}`` 收尾——不可能是截断产物。"""
        return not self.in_string and self.depth == 0 and text.rstrip().endswith(_OBJECT_END)


def repair_missing_values(text: str) -> tuple[str, int]:
    """整串修复：返回 (修复后的文本, 补值处数)。用于非流式与历史回放路径。"""
    scanner = ToolArgsScanner()
    return scanner.feed(text), scanner.repaired


def is_structurally_complete(text: str) -> bool:
    """整串判断参数是否结构完整（括号配平、以 ``}`` 收尾）。"""
    scanner = ToolArgsScanner()
    scanner.feed(text)
    return scanner.structurally_complete(text)
