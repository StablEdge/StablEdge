"""快照键 `question_rules` 的取值：待确定表的「什么时候用 / 禁止什么」（提问归属方案 §3.1、§8.1 定稿）。

怎么调用写在 question_* 工具的 description 里，这里不重复。只有本轮适用待确定表的主 Agent
取到正文；其余一律为空，快照段整段跳过，不输出 `(none)`。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

#: 定稿规则正文，逐字照抄，改动须经系统提示词会话同意。
QUESTION_RULES = (
    "This conversation is linked to other conversations (main/co-conversation), so ask the user anything "
    "that needs their decision, authorization or missing information through question_ask; it is recorded in "
    "the Pending decisions table.\n"
    "Status updates and progress reports are not questions.\n"
    "Never list questions to the user only in reply text.\n"
    "Check question_list before asking so you do not repeat an open or answered question.\n"
    "If you cannot continue this turn without the answer, use ask_user instead; it is recorded in the same table."
)


def question_rules_value(state: Mapping[str, Any]) -> str:
    """本轮注册了 question_* 工具（eligible 且不是子代理）才给规则，判据与工具注册同一处。"""
    from app.tools.question_scope import question_tools_enabled

    return QUESTION_RULES if question_tools_enabled(state) else ""
