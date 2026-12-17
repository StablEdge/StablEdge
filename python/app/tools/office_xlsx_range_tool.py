"""XLSX 按区间读表：统一 office 工具 read_range 的落地实现（批 4）。

经 Host `/secure/office/xlsx/read_range` → office-worker `xlsx.readRange`：worker 按路径开临时会话，
按表名和 A1 地址读一个区间，大表不用整本读出来。不单独注册为模型工具；只由 `office_tool._dispatch_office` 调用。
"""

from __future__ import annotations

from typing import Any

from app.config import config
from app.office_xlsx.range_constants import XLSX_READ_RANGE_ERROR_PREFIX, XLSX_READ_RANGE_MAX_CELLS
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy

_ALPHABET_SIZE = 26
_FIRST_LETTER = ord("A")
# 单元格文本里的这几个字符会打乱一行一格的输出，转义成可见形式。
_CELL_TEXT_ESCAPES = {"\\": "\\\\", "\t": "\\t", "\r": "\\r", "\n": "\\n"}


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def column_label(index: int) -> str:
    """0 基列号 → 列字母（0 → A，26 → AA）。"""
    n = index + 1
    label = ""
    while n > 0:
        n, rem = divmod(n - 1, _ALPHABET_SIZE)
        label = chr(_FIRST_LETTER + rem) + label
    return label


def _escape(text: str) -> str:
    return "".join(_CELL_TEXT_ESCAPES.get(ch, ch) for ch in text)


def format_range_result(result: dict[str, Any]) -> str:
    """worker 结果 → 给模型看的文本：表头几行说明，之后每个非空格一行 `地址<TAB>显示值[<TAB>=公式]`。"""
    lines = [
        f"sheet: {result.get('sheetName', '')}",
        f"sheets: {', '.join(result.get('sheets') or [])}",
        f"range: {result.get('range', '')}",
    ]
    if result.get("truncated"):
        lines.append(
            f"truncated: requested {result.get('requested', '')}, at most {XLSX_READ_RANGE_MAX_CELLS} cells per call; "
            "call read_range again for the rest"
        )
    lines.append("cell\tvalue\tformula")
    count = 0
    for row in result.get("rows") or []:
        row_number = int(row.get("r", 0)) + 1
        for cell in row.get("cells") or []:
            value = _escape(str(cell.get("v", "")))
            formula = cell.get("f")
            if not value and not formula:
                continue
            line = f"{column_label(int(cell.get('c', 0)))}{row_number}\t{value}"
            if formula:
                line += f"\t={_escape(str(formula))}"
            lines.append(line)
            count += 1
    if count == 0:
        lines.append("(no non-empty cells in range)")
    return "\n".join(lines)


async def read_xlsx_range(path: str, range_a1: str, sheet: str | None = None) -> str:
    """读一个区间；失败返回带宿主错误码的错误文本（如 `[OFFICE_SHEET_NOT_FOUND] …`），不抛出。"""
    try:
        result = await _proxy().office_xlsx_read_range(
            path,
            range_a1,
            sheet=sheet,
            thread_id=current_thread_id.get(),
        )
        return format_range_result(result)
    except Exception as exc:
        return f"{XLSX_READ_RANGE_ERROR_PREFIX}: {exc}"
