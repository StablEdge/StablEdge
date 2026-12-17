"""长期记忆在 system prompt 里的两段：记忆块本身，以及 memory 工具可用时的写入规则。"""

from __future__ import annotations

from collections.abc import Iterable

from app.primitives.tools import BaseTool
from app.tools.memory_constants import LONG_TERM_MEMORY_CONTEXT_INTRO, MEMORY_RULES_BLOCK

MEMORY_TOOL_NAME = "memory"


def long_term_memory_block(memory: str | None) -> str:
    body = (memory or "").strip()
    if not body:
        return ""
    return f"<long_term_memory>\n{LONG_TERM_MEMORY_CONTEXT_INTRO}\n\n{body}\n</long_term_memory>"


def memory_rules_block(tools: Iterable[BaseTool]) -> str:
    return MEMORY_RULES_BLOCK if any(tool.name == MEMORY_TOOL_NAME for tool in tools) else ""
