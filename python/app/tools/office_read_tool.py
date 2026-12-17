"""Read-only Office inspection tool for Chat mode."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.config import config
from app.office_docx.review_summary import compact_docx_inspect, review_text_lines
from app.primitives.tools import tool
from app.runtime.context import fs_scope_thread_id
from app.security_proxy import RustSecurityProxy

MAX_TEXT_CHARS = 24_000
MAX_DOCX_BLOCKS = 120
MAX_PPTX_SLIDES = 80
# worker 回包没给 maxCells 时的兜底；正式上限是 office-worker/xlsx-read-summary.mjs::READ_SUMMARY_MAX_CELLS。
MAX_XLSX_CELLS_PER_SHEET = 200
XLSX_HIDDEN_SHEET_MARK = " [隐藏]"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _clip(text: str, limit: int = MAX_TEXT_CHARS) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + "\n...[已截断]"


def _read_ext(path: str, kind: str = "auto") -> str:
    if kind and kind != "auto":
        return kind.lower().lstrip(".")
    return Path(path).suffix.lower().lstrip(".")


def _docx_text(model: dict[str, Any]) -> str:
    lines = ["[Word/DOCX 内容摘要]"]
    page = model.get("page") or {}
    if page:
        lines.append(f"页面: {page.get('widthTwips', '?')}x{page.get('heightTwips', '?')} twips")
    # 批注 / 修订摘要放在正文前：正文过长被整体截断时它仍在。
    lines.extend(review_text_lines(model))
    for idx, block in enumerate(model.get("blocks") or []):
        if idx >= MAX_DOCX_BLOCKS:
            lines.append("...[更多段落/表格已截断]")
            break
        if block.get("kind") == "paragraph":
            text = str(block.get("text") or "").strip()
            if text:
                lines.append(f"P{idx + 1}: {text}")
        elif block.get("kind") == "table":
            rows = block.get("rows") or []
            lines.append(f"Table{idx + 1}: {len(rows)} 行")
            for row in rows[:6]:
                cells = [str(c.get("text") or "").strip() for c in row.get("cells") or []]
                if any(cells):
                    lines.append("  | " + " | ".join(cells[:10]))
    return _clip("\n".join(lines))


def _pptx_text(model: dict[str, Any]) -> str:
    lines = ["[PowerPoint/PPTX 内容摘要]"]
    for slide in (model.get("slides") or [])[:MAX_PPTX_SLIDES]:
        index = int(slide.get("index") or 0) + 1
        lines.append(f"第 {index} 页:")
        for text in slide.get("texts") or []:
            text = str(text).strip()
            if text:
                lines.append(f"  - {text}")
        for shape in slide.get("shapes") or []:
            text = str(shape.get("text") or "").strip()
            if text:
                lines.append(f"  - {text}")
    if len(model.get("slides") or []) > MAX_PPTX_SLIDES:
        lines.append("...[更多幻灯片已截断]")
    return _clip("\n".join(lines))


def _xlsx_structure_lines(sheet: dict[str, Any]) -> list[str]:
    """冻结、合并区；没有就不写（小表输出和以前一致）。"""
    lines: list[str] = []
    freeze = [
        f"前 {n} {unit}"
        for n, unit in ((sheet.get("freezeRows") or 0, "行"), (sheet.get("freezeCols") or 0, "列"))
        if n
    ]
    if freeze:
        lines.append(f"  冻结: {'、'.join(freeze)}")
    merges = sheet.get("merges") or []
    merge_count = int(sheet.get("mergeCount") or len(merges))
    if merges:
        more = " ..." if merge_count > len(merges) else ""
        lines.append(f"  合并单元格(共 {merge_count} 处): {', '.join(merges)}{more}")
    return lines


def _xlsx_text(summary: dict[str, Any]) -> str:
    """read_content 的 xlsx 摘要：结构 + 每表前 maxCells 个非空格（worker xlsx.readSummary 的回包）。"""
    max_cells = int(summary.get("maxCells") or MAX_XLSX_CELLS_PER_SHEET)
    lines = ["[Excel/XLSX 内容摘要]"]
    for sheet in summary.get("sheets") or []:
        rows, cols = sheet.get("rowCount", "?"), sheet.get("colCount", "?")
        hidden = XLSX_HIDDEN_SHEET_MARK if sheet.get("visibility") not in (None, "visible") else ""
        lines.append(f"Sheet: {sheet.get('name', '')} ({rows} 行 x {cols} 列){hidden}")
        lines.extend(_xlsx_structure_lines(sheet))
        if sheet.get("truncated"):
            # 截断说明放在格子前面：整段被 _clip 截掉时它仍在
            lines.append(
                f"  [共 {rows} 行 x {cols} 列，以下只列前 {max_cells} 个非空单元格；"
                '其余用 office(action="read_range") 按区间读]'
            )
        for cell in (sheet.get("cells") or [])[:max_cells]:
            value = str(cell.get("value") or "").strip()
            formula = cell.get("formula")
            if value or formula:
                suffix = f" = {formula}" if formula else ""
                lines.append(f"  {cell.get('ref')}: {value}{suffix}")
    return _clip("\n".join(lines))


async def read_office_content(path: str, kind: str = "auto") -> str:
    """读取 Office 内容摘要；供统一 office 工具和兼容工具共用。"""
    proxy = _proxy()
    tid = fs_scope_thread_id()
    ext = _read_ext(path, kind)
    if ext == "docx":
        return _docx_text(await proxy.office_docx_inspect(path, thread_id=tid))
    if ext == "pptx":
        return _pptx_text(await proxy.office_pptx_inspect(path, thread_id=tid))
    if ext == "xlsx":
        # 走临时会话只取结构 + 前若干格（旧的 inspect 整本解析、跨表求值，大表会超时）
        return _xlsx_text(await proxy.office_xlsx_read_summary(path, thread_id=tid))
    return f"office_read 不支持该文件类型: {ext or '(unknown)'}"


async def inspect_office_layout(path: str, kind: str = "auto") -> str:
    """返回 Office 结构化版式模型；docx 的批注 / 修订按 ``compact_docx_inspect`` 压缩并截断，其余不裁剪。"""
    proxy = _proxy()
    tid = fs_scope_thread_id()
    ext = _read_ext(path, kind)
    if ext == "docx":
        result = compact_docx_inspect(await proxy.office_docx_inspect(path, thread_id=tid))
    elif ext == "pptx":
        result = await proxy.office_pptx_inspect(path, thread_id=tid)
    elif ext == "xlsx":
        result = await proxy.office_xlsx_inspect(path, thread_id=tid)
    else:
        return f"office inspect_layout 不支持该文件类型: {ext or '(unknown)'}"
    return json.dumps(result, ensure_ascii=False)


@tool
async def office_read(path: str, kind: str = "auto") -> str:
    """View local Office file content read-only; available in Chat mode.

    Supports:
    - Word: .docx
    - PowerPoint: .pptx
    - Excel: .xlsx

    path may be workspace-relative or absolute; this tool only reads a structured summary and never modifies the file.
    kind is one of auto/docx/pptx/xlsx.
    """
    try:
        return await read_office_content(path, kind)
    except Exception as e:
        return f"office_read error: {e}"
