"""参数不是合法 JSON 时附在错误结果里的正确写法示例（按工具名）。

光说"参数不合法"，模型常常换个地方再写错一次。这里给最常写错的几个工具各配一两条能直接照抄的调用：
示例用 ``json.dumps`` 生成，保证本身就是合法 JSON；字段与取值引用各工具的 schema 常量，不手抄。
没有登记的工具只给通用的 JSON 写法提醒。
"""

from __future__ import annotations

import json
from typing import Any

from app.tools.memory_constants import MEMORY_SCOPE_THREAD, MEMORY_SCOPES
from app.tools.shell_schema import TERMINAL_ACTION_EXECUTE, TERMINAL_ACTION_WRITE

__all__ = ["GENERIC_JSON_HINT", "INVALID_ARGS_EXAMPLES", "invalid_args_hint"]

GENERIC_JSON_HINT = "请检查：每个键都写了值，字符串用双引号括起，数字和 true/false 不加引号，键值对之间用逗号分隔。"
_EXAMPLE_PREFIX = "正确写法示例："
_EXAMPLE_SEPARATOR = "\n"
# 示例里的占位值：明显是占位，模型不会当成真实路径或编号照抄进记录。
_PLACEHOLDER_PATH = "a.txt"
_PLACEHOLDER_MEMORY_ID = "<memory_id>"
_PLACEHOLDER_REVISION = 3


def _call(args: dict[str, Any]) -> str:
    return json.dumps(args, ensure_ascii=False)


_TEXT_FILE_EXAMPLES = (
    "修改：" + _call({"action": "modify", "path": _PLACEHOLDER_PATH, "old_text": "原文", "new_text": "新文"}),
    "删除一段文本："
    + _call({"action": "modify", "path": _PLACEHOLDER_PATH, "delete_text": "要删除的原文"})
    + "（不要把 new_text 写成空值；也可以让 old_text / new_text 都带上相邻的一行作为锚点）",
)
_MEMORY_EXAMPLES = (
    "更新："
    + _call(
        {
            "action": "update",
            "memory_id": _PLACEHOLDER_MEMORY_ID,
            "text": "新内容",
            "expected_revision": _PLACEHOLDER_REVISION,
        }
    )
    + "（expected_revision 是整数、不加引号）",
    "记到本对话：" + _call({"action": "append", "scope": MEMORY_SCOPE_THREAD, "text": "要记的一句话"}),
    f"scope 只能是 {' / '.join(MEMORY_SCOPES)}；get / update / forget 按 memory_id 定位，scope 可省略。",
)
_TERMINAL_EXAMPLES = (
    "执行命令：" + _call({"action": TERMINAL_ACTION_EXECUTE, "command": "git status", "action_name": "查看改动"}),
    f"{TERMINAL_ACTION_EXECUTE} / {TERMINAL_ACTION_WRITE} 必须带 action_name"
    '（简短的用途说明）；命令里的双引号和反斜杠要转义成 \\" 和 \\\\。',
)

INVALID_ARGS_EXAMPLES: dict[str, tuple[str, ...]] = {
    "text_file": _TEXT_FILE_EXAMPLES,
    "memory": _MEMORY_EXAMPLES,
    "terminal": _TERMINAL_EXAMPLES,
}


def invalid_args_hint(tool_name: str) -> str:
    """该工具的改正提示：通用 JSON 提醒，加上登记过的正确写法示例。"""
    examples = INVALID_ARGS_EXAMPLES.get(tool_name)
    if not examples:
        return GENERIC_JSON_HINT
    return _EXAMPLE_SEPARATOR.join((GENERIC_JSON_HINT, _EXAMPLE_PREFIX, *examples))
