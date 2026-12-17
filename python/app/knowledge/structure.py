"""知识库结构约定（接入方案 §2）：标题级别校验、整库拼接、按章节切取。

`#` 是知识库名、`##` 是文档名，都由对象名称生成；文档正文从 `###` 开始。
校验与切分都跳过围栏代码块（``` 与 ~~~），代码里的 `#` 注释不算标题。
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from app.knowledge.constants import PREAMBLE_INDEX, PREAMBLE_TITLE

_FENCE_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
_ATX_RE = re.compile(r"^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$")
_SETEXT_H1_RE = re.compile(r"^ {0,3}=+[ \t]*$")
_SETEXT_H2_RE = re.compile(r"^ {0,3}-+[ \t]*$")
_BLOCK_START_RE = re.compile(r"^ {0,3}(?:[-*+>]|\d+[.)]|#)")

#: 文档正文允许的最高标题级别。
BODY_MIN_HEADING_LEVEL = 3
LIBRARY_HEADING_PREFIX = "# "
DOCUMENT_HEADING_PREFIX = "## "


@dataclass(frozen=True, slots=True)
class Heading:
    line_index: int
    level: int
    title: str


def _lines_outside_fences(lines: Sequence[str]) -> Iterator[tuple[int, str]]:
    fence = ""
    for index, line in enumerate(lines):
        match = _FENCE_RE.match(line)
        if fence:
            if match and match.group(1)[0] == fence[0] and len(match.group(1)) >= len(fence):
                fence = ""
            continue
        if match:
            fence = match.group(1)
            continue
        yield index, line


def iter_headings(markdown: str) -> list[Heading]:
    """正文里的全部标题（ATX 与 setext），按出现顺序。"""
    lines = markdown.splitlines()
    headings: list[Heading] = []
    previous: tuple[int, str] | None = None
    for index, line in _lines_outside_fences(lines):
        atx = _ATX_RE.match(line)
        if atx:
            headings.append(Heading(index, len(atx.group(1)), (atx.group(2) or "").strip()))
        elif previous is not None and previous[0] == index - 1 and _is_paragraph_line(previous[1]):
            if _SETEXT_H1_RE.match(line):
                headings.append(Heading(previous[0], 1, previous[1].strip()))
            elif _SETEXT_H2_RE.match(line):
                headings.append(Heading(previous[0], 2, previous[1].strip()))
        previous = (index, line)
    return headings


def _is_paragraph_line(line: str) -> bool:
    return bool(line.strip()) and not _BLOCK_START_RE.match(line) and not line.startswith(("    ", "\t"))


def reserved_headings(markdown: str) -> list[Heading]:
    """正文中不允许出现的 `#` / `##` 级标题。"""
    return [heading for heading in iter_headings(markdown) if heading.level < BODY_MIN_HEADING_LEVEL]


def assemble_library(library_name: str, documents: Sequence[tuple[str, str]]) -> str:
    """整库 Markdown：`# 知识库名` + 依次 `## 文档名` + 正文（接入方案 §2.2）。"""
    parts = [f"{LIBRARY_HEADING_PREFIX}{library_name}".rstrip()]
    for name, body in documents:
        parts.append(f"{DOCUMENT_HEADING_PREFIX}{name}".rstrip())
        if body.strip():
            parts.append(body.strip("\n"))
    return "\n\n".join(parts) + "\n"


def normalize_title(title: str) -> str:
    return " ".join(title.lstrip("#").split()).casefold()


@dataclass(frozen=True, slots=True)
class Section:
    """一个可单独读取的章节。``index`` 0 是导语，标题按出现顺序从 1 编号；行区间左闭右开。"""

    index: int
    level: int
    title: str
    heading_path: tuple[str, ...]
    start_line: int
    end_line: int


def list_sections(markdown: str) -> list[Section]:
    """全部章节：可选的导语 + 每个标题（含其下级标题，到下一个同级或更高级标题为止）。

    outline 的 index 与 read 的 section_index 都来自这里，保证编号一致；围栏代码块里的 `#` 不算标题。
    """
    lines = markdown.splitlines()
    headings = iter_headings(markdown)
    first_line = headings[0].line_index if headings else len(lines)
    sections: list[Section] = []
    if any(line.strip() for line in lines[:first_line]):
        sections.append(Section(PREAMBLE_INDEX, 0, PREAMBLE_TITLE, (), 0, first_line))
    stack: list[Heading] = []
    for position, heading in enumerate(headings):
        while stack and stack[-1].level >= heading.level:
            stack.pop()
        stack.append(heading)
        end = next((later.line_index for later in headings[position + 1 :] if later.level <= heading.level), len(lines))
        path = tuple(item.title for item in stack)
        sections.append(Section(position + 1, heading.level, heading.title, path, heading.line_index, end))
    return sections


def section_text(markdown: str, section: Section) -> str:
    lines = markdown.splitlines()
    return "\n".join(lines[section.start_line : section.end_line]).rstrip("\n") + "\n"


def section_char_span(markdown: str, section: Section) -> tuple[int, int]:
    """章节在原文里的字符区间 ``[start, end)``（含行尾换行），供把按章节读到的内容折算成全文覆盖。"""
    offsets = [0]
    for line in markdown.splitlines(keepends=True):
        offsets.append(offsets[-1] + len(line))
    last = len(offsets) - 1
    return offsets[min(section.start_line, last)], offsets[min(section.end_line, last)]


def extract_section(markdown: str, title: str) -> str | None:
    """取第一个标题为 ``title`` 的章节（含标题行）；找不到返回 None。同名章节请用 ``list_sections`` 按编号取。

    ``title`` 可带或不带 `###` 前缀，比较时忽略首尾空白与大小写。
    """
    wanted = normalize_title(title)
    if not wanted:
        return None
    for section in list_sections(markdown):
        if section.index != PREAMBLE_INDEX and normalize_title(section.title) == wanted:
            return section_text(markdown, section)
    return None
