"""Constants for file tools."""

FILE_CREATE_SOFT_LIMIT_CHARS = 16_000

# read 的硬上限。shell_execute 的输出早已由 Rust 侧截断，read 若不设限，
# 模型就能用「shell 写文件 → read 读回」把任意大小的内容（典型是 base64
# 图片 data URL）灌进上下文。单行上限单独存在：offset/limit 是按行切的，
# 对「整个文件只有一行、长达几十万字符」的 base64 文件毫无作用。
FILE_READ_MAX_CHARS = 40_000
FILE_READ_MAX_LINE_CHARS = 2_000

# 批量读：一次调用读多个文件或同一文件的多段，省掉每个调用各自的参数与回执开销。
# 总预算与单文件读取同一上限，按份数均分，保证批量读不会比单次读灌进更多内容；
# 份数上限防止均分后每份太小、几乎每份都要续读。
FILE_READ_BATCH_MAX_FILES = 10
FILE_READ_BATCH_MAX_CHARS = FILE_READ_MAX_CHARS
FILE_READ_BATCH_HEADER = "=== {path} ==="
FILE_READ_BATCH_ALL_FAILED = "Error: 批量读取的 {count} 个文件全部失败。"

GREP_MODE_CONTENT = "content"
GREP_DEFAULT_PATH = "."
GREP_DEFAULT_LIMIT = 50
GREP_DEFAULT_CONTEXT = 0
GREP_QUERY_REQUIRED = "Error: query is required."
