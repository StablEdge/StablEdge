"""Office 选区引用（Word / Excel / PowerPoint 编辑器里 Ctrl+C 贴进对话的引用块）渲染成上下文块。

正文里的 `<office-ref:...>` 标记只有路径和位置；选中的文字随 `office_references` 结构化下发，
由这里拼成「文件 + 位置 + 选中文字」的块，和代码引用一样进 head 的 references 键（无 head 的
团队 / 任务画布链路则直接前置到用户输入）。
"""

from __future__ import annotations

import json
import re

from .reference_contracts import OfficeReferenceItem

#: 轮初 head 计算上下文与请求体里的字段名（与前端 `sendDispatch` / Rust `request.rs` 同名）。
OFFICE_REFERENCES_FIELD = "office_references"
#: 单条选区文字上限，与前端 `CODE_REF_MAX_SNAPSHOT_CHARS` 同口径；前端已截断，这里兜底防超长请求。
OFFICE_REF_MAX_TEXT_CHARS = 8000
#: 一条消息最多展开的 Office 引用条数，超出的只报条数，避免一次塞满上下文。
OFFICE_REF_MAX_ITEMS = 10
#: locator 原样写进块里（紧凑 JSON）的上限；超长整行不写，截掉一半的 JSON 模型反而会读错。
OFFICE_REF_MAX_LOCATOR_CHARS = 2000

OFFICE_REF_HEADER = (
    "[Referenced Office content]\n"
    "Below are parts of Word, Excel or PowerPoint files the user selected in the editor and pasted as "
    "<office-ref:...> markers; the text is a snapshot of the selection at copy time:"
)
OFFICE_REF_FOOTER = "[End of Office references]"
OFFICE_REF_TRUNCATED_MARK = " (truncated)"
OFFICE_REF_LOCATOR_PREFIX = "Locator: "
OFFICE_REF_LOCATOR_OMITTED = "Locator: (omitted, too long)"
OFFICE_REF_OMITTED_TEMPLATE = "({count} more Office references omitted; read those files yourself if needed.)"
#: kind → 给模型看的应用名；未知 kind 原样显示。
OFFICE_KIND_NAMES: dict[str, str] = {"docx": "Word", "xlsx": "Excel", "pptx": "PowerPoint"}

_FENCE_CHAR = "`"
_FENCE_MIN = 3
_BACKTICK_RUN = re.compile(f"{_FENCE_CHAR}+")


def fence_for(text: str) -> str:
    """比正文里最长的反引号串多一个，选中文字里自带 ``` 时也不会提前闭合代码块（插件包裹说明共用）。"""
    longest = max((len(run) for run in _BACKTICK_RUN.findall(text)), default=0)
    return _FENCE_CHAR * max(_FENCE_MIN, longest + 1)


def _locator_line(locator: dict[str, object]) -> str:
    """locator 原样透传（含 PPT 选中对象的 `shapeIds` 等前端新加的字段），sidecar 不按字段名分支。"""
    if not locator:
        return ""
    encoded = json.dumps(locator, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(encoded) > OFFICE_REF_MAX_LOCATOR_CHARS:
        return f"\n{OFFICE_REF_LOCATOR_OMITTED}"
    return f"\n{OFFICE_REF_LOCATOR_PREFIX}{encoded}"


def _format_one(ref: OfficeReferenceItem) -> str:
    text = ref.text[:OFFICE_REF_MAX_TEXT_CHARS]
    truncated = ref.truncated or len(ref.text) > OFFICE_REF_MAX_TEXT_CHARS
    mark = OFFICE_REF_TRUNCATED_MARK if truncated else ""
    app = OFFICE_KIND_NAMES.get(ref.kind, ref.kind)
    where = f" ({ref.label})" if ref.label else ""
    fence = fence_for(text)
    return f"\n{app} file: {ref.path}{where}{mark}{_locator_line(ref.locator)}\n{fence}\n{text}\n{fence}"


def format_office_references(refs: list[OfficeReferenceItem] | None) -> str:
    """把 Office 选区渲染成 agent 可读的上下文块；无引用返回空串。"""
    if not refs:
        return ""
    sections = [OFFICE_REF_HEADER, *(_format_one(ref) for ref in refs[:OFFICE_REF_MAX_ITEMS])]
    omitted = len(refs) - OFFICE_REF_MAX_ITEMS
    if omitted > 0:
        sections.append(f"\n{OFFICE_REF_OMITTED_TEMPLATE.format(count=omitted)}")
    sections.append(f"\n{OFFICE_REF_FOOTER}")
    return "\n".join(sections)


def prepend_office_references(content: str, refs: list[OfficeReferenceItem] | None) -> str:
    """无 head 链路：把 Office 选区块拼到用户输入前；无引用时原样返回。"""
    block = format_office_references(refs)
    return f"{block}\n\n{content}" if block else content
