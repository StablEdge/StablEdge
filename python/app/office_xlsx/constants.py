OFFICE_XLSX_DOC_KIND = "xlsx"
ROUTE_XLSX_SAVE = "/secure/office/xlsx/save"
XLSX_SAVE_TIMEOUT_SECONDS = 60.0
# 能力位（附录 A.8）：宿主转发 worker `xlsx.capabilities`，第一次会拉起 worker。对话轮次只在后台问，
# 问不到按保守值走，退避这么久再问。
ROUTE_XLSX_CAPS = "/secure/office/xlsx/caps"
XLSX_CAPS_TIMEOUT_SECONDS = 5.0
XLSX_CAPS_RETRY_BACKOFF_SECONDS = 60.0
XLSX_ERROR_PREFIX = "office xlsx apply_changes error"

# 与 office-worker/xlsx-write.mjs::XLSX_OP 一致；宿主 OfficeOp（office_worker/types.rs）按同一组 kind 反序列化。
XLSX_OP_SET_CELL_VALUE = "xlsx_set_cell_value"
XLSX_OP_SET_CELL_FORMULA = "xlsx_set_cell_formula"
XLSX_OP_ADD_SHEET = "xlsx_add_sheet"
XLSX_OP_DELETE_SHEET = "xlsx_delete_sheet"
# 批 3 表格工具（字段见 src-tauri/src/office_worker/xlsx_op_types.rs，worker 处理器见 office-worker/xlsx-op-tools.mjs）。
XLSX_OP_INSERT_ROWS = "xlsx_insert_rows"
XLSX_OP_DELETE_ROWS = "xlsx_delete_rows"
XLSX_OP_INSERT_COLS = "xlsx_insert_cols"
XLSX_OP_DELETE_COLS = "xlsx_delete_cols"
XLSX_OP_RENAME_SHEET = "xlsx_rename_sheet"
XLSX_OP_SET_RANGE_STYLE = "xlsx_set_range_style"
XLSX_OP_COPY_RANGE_STYLE = "xlsx_copy_range_style"
XLSX_OP_SORT_RANGE = "xlsx_sort_range"
XLSX_OP_SET_FREEZE = "xlsx_set_freeze"
XLSX_OP_SET_COL_WIDTH = "xlsx_set_col_width"
XLSX_OP_SET_ROW_HEIGHT = "xlsx_set_row_height"
XLSX_OP_REPLACE_TEXT = "xlsx_replace_text"
XLSX_OP_KINDS = frozenset(
    {
        XLSX_OP_SET_CELL_VALUE,
        XLSX_OP_SET_CELL_FORMULA,
        XLSX_OP_ADD_SHEET,
        XLSX_OP_DELETE_SHEET,
        XLSX_OP_INSERT_ROWS,
        XLSX_OP_DELETE_ROWS,
        XLSX_OP_INSERT_COLS,
        XLSX_OP_DELETE_COLS,
        XLSX_OP_RENAME_SHEET,
        XLSX_OP_SET_RANGE_STYLE,
        XLSX_OP_COPY_RANGE_STYLE,
        XLSX_OP_SORT_RANGE,
        XLSX_OP_SET_FREEZE,
        XLSX_OP_SET_COL_WIDTH,
        XLSX_OP_SET_ROW_HEIGHT,
        XLSX_OP_REPLACE_TEXT,
    }
)

# 批 2（Excel 编辑与保存）：按用户输入口径写一片格子，字段见 src-tauri/src/office_worker/xlsx_edit_op_types.rs。
XLSX_OP_SET_RANGE_VALUES = "xlsx_set_range_values"
XLSX_OP_KINDS = XLSX_OP_KINDS | {XLSX_OP_SET_RANGE_VALUES}
XLSX_RANGE_VALUES_DESCRIPTION = (
    " xlsx_set_range_values{sheet_id,range,values} writes a block as if typed: values is a 2D array of strings "
    "the size of range (or [[v]] to fill it); '=...' is a formula, TRUE/FALSE a boolean, #N/A etc. an error, "
    "plain numbers numeric, a leading ' forces text, '' clears the value and keeps the style."
)

# --- 批 4（打磨，结构体见 src-tauri/src/office_worker/xlsx_polish_ops.rs）---
XLSX_OP_FILL_RANGE = "xlsx_fill_range"
XLSX_OP_MOVE_RANGE = "xlsx_move_range"
XLSX_OP_DELETE_OBJECT = "xlsx_delete_object"
XLSX_OP_MOVE_OBJECT = "xlsx_move_object"
XLSX_OP_INSERT_IMAGE = "xlsx_insert_image"
XLSX_POLISH_OP_KINDS = frozenset(
    {
        XLSX_OP_FILL_RANGE,
        XLSX_OP_MOVE_RANGE,
        XLSX_OP_DELETE_OBJECT,
        XLSX_OP_MOVE_OBJECT,
        XLSX_OP_INSERT_IMAGE,
    }
)
XLSX_OP_KINDS = XLSX_OP_KINDS | XLSX_POLISH_OP_KINDS
# 只给 Agent 说插图（本机路径由宿主校验、读取）；其余批 4 op 是界面操作用的，不写进说明。
XLSX_INSERT_IMAGE_DESCRIPTION = (
    " xlsx_insert_image{sheet_id,image_path,anchor,name?,alt_text?} inserts a floating picture from a local file "
    "inside the allowed file scope (PNG/JPEG/GIF/BMP/WebP, max 20 MB). anchor uses 0-based col/row (A1 = col 0, "
    "row 0) and EMU sizes (1 px = 9525 EMU): "
    "{type:'oneCell',from:{col,row,colOffEmu:0,rowOffEmu:0},ext:{cx,cy}} "
    "keeps the picture's size, "
    "{type:'twoCell',from:{...},to:{...}} stretches it over a cell range."
)

# 问不到 worker 能力位时的保守值：只认旧路径（xlsx-write.mjs::WHOLE_OPS）的 op。能问到时一律以 worker 上报为准。
XLSX_WHOLE_OP_KINDS = frozenset(
    {
        XLSX_OP_SET_CELL_VALUE,
        XLSX_OP_SET_CELL_FORMULA,
        XLSX_OP_SET_RANGE_VALUES,
        XLSX_OP_ADD_SHEET,
        XLSX_OP_DELETE_SHEET,
    }
)
