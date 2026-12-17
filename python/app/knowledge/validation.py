"""入参前置校验：与《Storage API 接口文档》§5.1–§5.3 的字段约束一致，避免发出必然 422 的请求。"""

from __future__ import annotations

from datetime import datetime

from app.knowledge.constants import (
    CONTENT_MAX_CHARS,
    NAME_MAX_CHARS,
    QUERY_MAX_CHARS,
    UUID_PATTERN,
)
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.structure import Heading, reserved_headings

_NAME_FORBIDDEN = frozenset({".", ".."})
_NAME_FORBIDDEN_CHARS = ("/", "\\", "\x00")
_HEADING_EXAMPLES_MAX = 3
_ATX_MARK = "#"
_SETEXT_JOIN = " / "


def require_uuid(value: object, field: str) -> str:
    text = str(value or "").strip()
    if not UUID_PATTERN.match(text):
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, f"{field} 必须是 32 位十六进制 UUID")
    return text.lower()


def require_name(value: object) -> str:
    name = str(value or "").strip()
    if not name or len(name) > NAME_MAX_CHARS:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, f"name 去首尾空白后应为 1～{NAME_MAX_CHARS} 字符")
    if (
        name in _NAME_FORBIDDEN
        or any(char in name for char in _NAME_FORBIDDEN_CHARS)
        or any(ord(char) < 0x20 for char in name)
    ):
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, "name 不能是 . / ..，不能含 / \\ 与控制字符")
    return name


def require_query(value: object) -> str:
    query = str(value or "").strip()
    if not query or len(query) > QUERY_MAX_CHARS:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, f"query 应为 1～{QUERY_MAX_CHARS} 字符")
    return query


def has_timezone(value: str) -> bool:
    """写入前提必须是带时区的 ISO 时间戳（后端对无时区值 422）；只判断、不改写原值。"""
    try:
        return datetime.fromisoformat(value).tzinfo is not None
    except ValueError:
        return False


def _heading_example(lines: list[str], heading: Heading) -> str:
    """报错里引用用户原文：setext 标题把标题行和下划线行一起列出，不改写成 `#` 形式。"""
    index = heading.line_index
    line = lines[index].strip() if index < len(lines) else heading.title
    if line.startswith(_ATX_MARK) or index + 1 >= len(lines):
        return f"第 {index + 1} 行「{line}」"
    return f"第 {index + 1}～{index + 2} 行「{line}{_SETEXT_JOIN}{lines[index + 1].strip()}」"


def require_body(value: object) -> str:
    """正文：长度上限 + 不含 `#` / `##` 标题（接入方案 §2.2、§4.3）。"""
    content = str(value if value is not None else "")
    if len(content) > CONTENT_MAX_CHARS:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, f"正文超过 {CONTENT_MAX_CHARS} 字符上限")
    reserved = reserved_headings(content)
    if reserved:
        lines = content.splitlines()
        examples = "；".join(_heading_example(lines, heading) for heading in reserved[:_HEADING_EXAMPLES_MAX])
        raise KnowledgeError(KnowledgeErrorCode.HEADING_RESERVED, examples)
    return content
