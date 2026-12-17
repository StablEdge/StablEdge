"""read 的章节选择：按 section 标题或 section_index 编号取一节（编号与 outline 同源，见 structure.list_sections）。

标题完全一致（忽略首尾空白、大小写与 `#` 前缀，也可写完整标题路径 `A > B`）优先；同名多个时要求改用编号。
都不一致、但恰好一个标题包含所给文字时直接返回，并在头信息标注，省掉模型为措辞差异多走一轮 outline。
"""

from __future__ import annotations

from dataclasses import dataclass

from app.knowledge.constants import (
    PREAMBLE_INDEX,
    PREAMBLE_TITLE,
    SECTION_CANDIDATES_MAX,
    SECTION_CANDIDATES_MAX_CHARS,
    SECTION_MATCH_PARTIAL,
    SECTION_PATH_SEPARATOR,
)
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.structure import Section, list_sections, normalize_title, section_text

SECTION_ARGS_EXCLUSIVE = "section 与 section_index 只能给一个"
SECTION_INDEX_INVALID = f"section_index 必须是 ≥{PREAMBLE_INDEX} 的整数（{PREAMBLE_INDEX} 表示第一个标题之前的导语）"
SECTION_INDEX_MISSING = "section_index={index} 不存在"
PREAMBLE_MISSING = "本文档第一个标题之前没有导语"
NO_SECTIONS = "文档没有任何章节，请直接读全文"
CANDIDATES_ALL = "现有章节（index: 标题路径）：{items}"
CANDIDATES_PARTIAL = "有多个章节标题包含这段文字（index: 标题路径）：{items}"
CANDIDATES_SAME_NAME = "同名章节（index: 标题路径）：{items}"
CANDIDATES_MORE = "…等共 {total} 个，完整列表用 outline 查看"
CANDIDATE_SEPARATOR = "；"
DETAIL_SEPARATOR = "。"


@dataclass(frozen=True, slots=True)
class SectionRequest:
    title: str = ""
    index: int | None = None


@dataclass(frozen=True, slots=True)
class SelectedSection:
    section: Section
    text: str
    #: 非空表示没有精确同名、按「标题包含这段文字」唯一匹配到。
    partial_query: str = ""


def section_request(section: object, section_index: object) -> SectionRequest | None:
    """校验 section / section_index（二选一）；都没给时返回 None，表示读全文。不发请求，供调用方前置。"""
    title = str(section).strip() if section is not None else ""
    if section_index is None:
        return SectionRequest(title=title) if title else None
    if title:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, SECTION_ARGS_EXCLUSIVE)
    if isinstance(section_index, bool) or not isinstance(section_index, int) or section_index < PREAMBLE_INDEX:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, SECTION_INDEX_INVALID)
    return SectionRequest(index=section_index)


def _label(section: Section) -> str:
    path = SECTION_PATH_SEPARATOR.join(section.heading_path) or section.title
    return f"{section.index}: {path}"[:SECTION_CANDIDATES_MAX_CHARS]


def _candidates(template: str, sections: list[Section]) -> str:
    if not sections:
        return NO_SECTIONS
    items: list[str] = []
    used = 0
    for section in sections[:SECTION_CANDIDATES_MAX]:
        label = _label(section)
        if items and used + len(label) > SECTION_CANDIDATES_MAX_CHARS:
            break
        items.append(label)
        used += len(label) + len(CANDIDATE_SEPARATOR)
    text = CANDIDATE_SEPARATOR.join(items)
    if len(items) < len(sections):
        text += CANDIDATES_MORE.format(total=len(sections))
    return template.format(items=text)


def _matches(section: Section, wanted: str) -> bool:
    path = SECTION_PATH_SEPARATOR.join(section.heading_path)
    return normalize_title(section.title) == wanted or normalize_title(path) == wanted


def _by_index(markdown: str, sections: list[Section], index: int) -> SelectedSection:
    found = next((section for section in sections if section.index == index), None)
    if found is not None:
        return SelectedSection(found, section_text(markdown, found))
    reason = PREAMBLE_MISSING if index == PREAMBLE_INDEX else SECTION_INDEX_MISSING.format(index=index)
    detail = reason + DETAIL_SEPARATOR + _candidates(CANDIDATES_ALL, sections)
    raise KnowledgeError(KnowledgeErrorCode.SECTION_NOT_FOUND, detail)


def select_section(markdown: str, request: SectionRequest) -> SelectedSection:
    """按请求取章节；找不到 / 同名时抛带候选清单的 KnowledgeError。"""
    sections = list_sections(markdown)
    if request.index is not None:
        return _by_index(markdown, sections, request.index)
    wanted = normalize_title(request.title)
    if wanted == normalize_title(PREAMBLE_TITLE):
        return _by_index(markdown, sections, PREAMBLE_INDEX)
    headings = [section for section in sections if section.index != PREAMBLE_INDEX]
    exact = [section for section in headings if wanted and _matches(section, wanted)]
    if len(exact) == 1:
        return SelectedSection(exact[0], section_text(markdown, exact[0]))
    if exact:
        raise KnowledgeError(KnowledgeErrorCode.SECTION_AMBIGUOUS, _candidates(CANDIDATES_SAME_NAME, exact))
    partial = [section for section in headings if wanted and wanted in normalize_title(section.title)]
    if len(partial) == 1:
        return SelectedSection(partial[0], section_text(markdown, partial[0]), request.title)
    if partial:
        raise KnowledgeError(KnowledgeErrorCode.SECTION_NOT_FOUND, _candidates(CANDIDATES_PARTIAL, partial))
    raise KnowledgeError(KnowledgeErrorCode.SECTION_NOT_FOUND, _candidates(CANDIDATES_ALL, sections))


def section_fields(selected: SelectedSection | None) -> dict[str, object]:
    """read 头信息里的章节字段；读全文时为空。"""
    if selected is None:
        return {}
    fields: dict[str, object] = {"section": selected.section.title, "section_index": selected.section.index}
    if selected.partial_query:
        fields["section_query"] = selected.partial_query
        fields["section_matched"] = SECTION_MATCH_PARTIAL
    return fields
