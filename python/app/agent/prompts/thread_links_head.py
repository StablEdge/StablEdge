"""head 的 `co_conversations` / `lead_conversation` 两个键（主从对话方案 §6.2，P2a）。

数据由宿主按 `thread_link` 每轮下发（`MessageRequest.thread_links`），只列关系、不带状态。
标题与项目名是不可信文本：宿主已中和，这里再中和一遍并加引号转义，书写时还会做 Definition 标签转义。
没有协作对话 / 不是协作对话时取值为空：模型看过就由 `decide_head` 写成清空值，没看过就不发。
thread id 原样写进 head，先按 `THREAD_ID_PATTERN` 校验：不合规的协作对话条目丢掉，主导对话不合规当作没有。
改名前的 `sub_conversations` / `main_conversation` 由 `definition_keys.RETIRED_HEAD_KEYS` 负责清空。
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

from app.agent.prompts.neutralize import neutralize
from app.tools.conversation_constants import THREAD_ID_PATTERN

#: 空标题时的占位（模型侧英文）。
UNTITLED = "(untitled)"
SUB_ITEM_PREFIX = "- "
#: 跨项目时附在标题后的项目名。
PROJECT_SUFFIX = " (project {name})"
#: `lead_conversation` 末尾说明本对话与它的关系。
LEAD_RELATION = "; this conversation is its co-conversation"
#: 上报字段名：新名优先，旧名（改名前的宿主 / 映射输入）兜底。
CO_FIELD, LEGACY_SUB_FIELD = "co_conversations", "sub_conversations"
LEAD_FIELD, LEGACY_MAIN_FIELD = "lead_conversation", "main_conversation"
_THREAD_ID_RE = re.compile(THREAD_ID_PATTERN)


def _quoted(text: str | None) -> str:
    """压成一行、中和伪造标签并加引号（JSON 转义引号与反斜杠）。"""
    flat = " ".join(str(text or "").split())
    return json.dumps(neutralize(flat), ensure_ascii=False) if flat else UNTITLED


def _field(item: Any, name: str) -> Any:
    return item.get(name) if isinstance(item, Mapping) else getattr(item, name, None)


def valid_thread_id(value: Any) -> bool:
    """对话 id 是否合规：写进 head 前的格式校验，不合规的条目整条不输出。"""
    return isinstance(value, str) and _THREAD_ID_RE.fullmatch(value) is not None


def linked_line(item: Any) -> str:
    """一个对端对话：thread id、标题；两端不在同一项目且有项目名时附项目名。"""
    line = f"{_field(item, 'thread_id')} {_quoted(_field(item, 'title'))}"
    project = _field(item, "workspace_name")
    if _field(item, "cross_workspace") and project and str(project).strip():
        line += PROJECT_SUFFIX.format(name=_quoted(project))
    return line


def co_conversations_value(links: Any) -> str:
    """本对话作为主导对话时名下的协作对话，按左栏顺序一行一个；没有时为空。"""
    subs = _field(links, CO_FIELD) or _field(links, LEGACY_SUB_FIELD) or ()
    return "\n".join(
        f"{SUB_ITEM_PREFIX}{linked_line(item)}" for item in subs if valid_thread_id(_field(item, "thread_id"))
    )


def lead_conversation_value(links: Any) -> str:
    """本对话作为协作对话时所挂的主导对话；不是协作对话时为空。"""
    lead = _field(links, LEAD_FIELD) or _field(links, LEGACY_MAIN_FIELD)
    return f"{linked_line(lead)}{LEAD_RELATION}" if lead and valid_thread_id(_field(lead, "thread_id")) else ""
