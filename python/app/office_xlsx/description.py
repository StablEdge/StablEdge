"""office 工具说明里 xlsx 那一段（拼进 app/tools/office_tool.py 的 description）。

按 op 拆段，只拼当前能力位（app/office_xlsx/capabilities.py）里有的 op：按路径保存没接上时
只列旧路径认的几种，接上后自动列全，不用再改这里。
字段与 src-tauri/src/office_worker/xlsx_op_types.rs 一致；改 op 时两边一起改。
"""

from __future__ import annotations

from collections.abc import Iterable

from app.office_xlsx import constants as c

_PREAMBLE = (
    "\nxlsx ops (sheet_id is the sheetId or sheet name returned by read_content/inspect_layout; "
    "cells like B3, ranges like A1:D20, columns as letters, rows 1-based): "
)
_EPILOGUE = (
    ". If any op fails, nothing in the batch is written and an error code is returned "
    "(e.g. OFFICE_SHEET_NOT_FOUND / OFFICE_CELL_REF_INVALID / OFFICE_OP_INVALID)."
)
_STRUCTURE_NOTE = (
    "insert goes before start; formulas, merges, conditional formats, validations, names and charts are "
    "shifted like Excel, deleted references become #REF!"
)

# (kind, 说明)：顺序即说明里的顺序。xlsx_set_range_values 的文字归批 2，放在 constants.py。
_OP_TEXTS: tuple[tuple[str, str], ...] = (
    (c.XLSX_OP_SET_CELL_VALUE, "xlsx_set_cell_value{sheet_id,cell,value}"),
    (c.XLSX_OP_SET_CELL_FORMULA, "xlsx_set_cell_formula{sheet_id,cell,formula}"),
    (c.XLSX_OP_SET_RANGE_VALUES, c.XLSX_RANGE_VALUES_DESCRIPTION),
    (c.XLSX_OP_ADD_SHEET, "xlsx_add_sheet{name}"),
    (c.XLSX_OP_DELETE_SHEET, "xlsx_delete_sheet{sheet_id}"),
    (c.XLSX_OP_RENAME_SHEET, "xlsx_rename_sheet{sheet_id,new_name}"),
    (c.XLSX_OP_INSERT_ROWS, "xlsx_insert_rows{sheet_id,start_row,count}"),
    (c.XLSX_OP_DELETE_ROWS, "xlsx_delete_rows{sheet_id,start_row,count}"),
    (c.XLSX_OP_INSERT_COLS, "xlsx_insert_cols{sheet_id,start_col,count}"),
    (c.XLSX_OP_DELETE_COLS, "xlsx_delete_cols{sheet_id,start_col,count}"),
    (
        c.XLSX_OP_SET_RANGE_STYLE,
        "xlsx_set_range_style{sheet_id,range,style{bold,italic,underline,strike,font_name,font_size_pt,"
        "font_color RRGGBB or '' for automatic,fill_color RRGGBB or '' for none,"
        "h_align general|left|center|right|justify,v_align top|center|bottom,wrap_text,"
        "num_fmt Excel format code,border none|all|outside|top|bottom|left|right}} (only given fields change)",
    ),
    (
        c.XLSX_OP_COPY_RANGE_STYLE,
        "xlsx_copy_range_style{sheet_id,target_range,source_range,source_sheet_id?} (paste formats, tiled)",
    ),
    (
        c.XLSX_OP_SORT_RANGE,
        "xlsx_sort_range{sheet_id,range,keys[{col,descending?}],has_header?} (stable, whole rows move, "
        "blanks last; fails on merged cells)",
    ),
    (c.XLSX_OP_SET_FREEZE, "xlsx_set_freeze{sheet_id,rows,cols} (0,0 unfreezes)"),
    (
        c.XLSX_OP_SET_COL_WIDTH,
        "xlsx_set_col_width{sheet_id,start_col,end_col,width?,hidden?} (width in characters)",
    ),
    (c.XLSX_OP_SET_ROW_HEIGHT, "xlsx_set_row_height{sheet_id,start_row,end_row,height_pt?,hidden?}"),
    (
        c.XLSX_OP_REPLACE_TEXT,
        "xlsx_replace_text{sheet_id?,range?,find,replace,match_case?,whole_cell?} (constant cells only, "
        "formulas are skipped; no sheet_id means every sheet)",
    ),
    (c.XLSX_OP_INSERT_IMAGE, c.XLSX_INSERT_IMAGE_DESCRIPTION),
)
# 附注：只要列出了其中任一 op 就带上。
_NOTES: tuple[tuple[frozenset[str], str], ...] = (
    (
        frozenset({c.XLSX_OP_INSERT_ROWS, c.XLSX_OP_DELETE_ROWS, c.XLSX_OP_INSERT_COLS, c.XLSX_OP_DELETE_COLS}),
        f"rows/cols: {_STRUCTURE_NOTE}",
    ),
)


def xlsx_ops_description(ops: Iterable[str]) -> str:
    """只拼 `ops` 里有的 op；一个都没有时返回空串。"""
    available = frozenset(ops)
    parts = [text.strip().rstrip(".") for kind, text in _OP_TEXTS if kind in available]
    if not parts:
        return ""
    parts += [text for kinds, text in _NOTES if kinds & available]
    return _PREAMBLE + "; ".join(parts) + _EPILOGUE
