# office read_range（批 4）：与 src-tauri/src/office_worker/xlsx_read_range.rs、office-worker/xlsx-read-range.mjs 一致。
ROUTE_XLSX_READ_RANGE = "/secure/office/xlsx/read_range"
# 宿主侧 worker 超时 120 秒，这里多留 10 秒给路由和序列化。
XLSX_READ_RANGE_TIMEOUT_SECONDS = 130.0
XLSX_READ_RANGE_ERROR_PREFIX = "office read_range error"
# 与 worker READ_RANGE_MAX_CELLS 一致，只用于工具说明和截断提示。
XLSX_READ_RANGE_MAX_CELLS = 20000

# office read_content 读 xlsx（批 4，0.4.5.x）：与 src-tauri/src/office_worker/xlsx_read_summary.rs、
# office-worker/xlsx-read-summary.mjs 一致。每表列出的格数上限由 worker 回包 maxCells 给，这里不另写。
ROUTE_XLSX_READ_SUMMARY = "/secure/office/xlsx/read_summary"
# 宿主侧 worker 超时 120 秒，这里多留 10 秒给路由和序列化。
XLSX_READ_SUMMARY_TIMEOUT_SECONDS = 130.0
