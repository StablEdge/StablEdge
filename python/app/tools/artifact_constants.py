"""Constants for explicit agent artifact registration."""

ARTIFACT_REPORT_TOOL_NAME = "artifact_report"
ARTIFACT_RECORD_ROUTE = "/secure/agent-output/record"
ARTIFACT_RECORD_TIMEOUT_SECONDS = 30.0
ARTIFACT_IDEMPOTENCY_SEPARATOR = ":"
ARTIFACT_NO_CONTEXT_PREFIX = "no-context"
ARTIFACT_LOG_EVENT = "artifact_record_failed"

# 宿主错误码：值与 src-tauri/src/agent_output/constants.rs 的 `codes` 一致。
ARTIFACT_CODE_PATH_NOT_FOUND = "AGENT_OUTPUT_PATH_NOT_FOUND"
ARTIFACT_CODE_PATH_IS_DIRECTORY = "AGENT_OUTPUT_PATH_IS_DIRECTORY"
# sidecar 判定的错误码：路径需用户确认；宿主没给结构化错误码时的兜底。
ARTIFACT_CODE_PATH_NEEDS_APPROVAL = "ARTIFACT_PATH_NEEDS_APPROVAL"
ARTIFACT_CODE_RECORD_FAILED = "ARTIFACT_RECORD_FAILED"

# path_classify 的决策值（宿主 routes/path_policy.rs）。
ARTIFACT_DECISION_DENY = "deny"
ARTIFACT_DECISION_ASK = "ask"

# 宿主错误信封字段：agent_output 路由用顶层 code/message/retryable，
# 通用 SecurityError 用 {"error": {"type", "message"}}。
HOST_ERROR_FIELD_CODE = "code"
HOST_ERROR_FIELD_MESSAGE = "message"
HOST_ERROR_FIELD_RETRYABLE = "retryable"
HOST_ERROR_FIELD_NESTED = "error"
HOST_ERROR_FIELD_TYPE = "type"
HOST_ERROR_FIELD_ENTRIES = "entries"
HOST_ERROR_FIELD_TRUNCATED = "truncated"
HOST_ERROR_FIELD_PATH = "path"
HOST_ERROR_FIELD_IS_DIR = "is_dir"

# 目录候选：只列一层，最多这么多个文件名。
ARTIFACT_DIR_CANDIDATE_LIMIT = 20
ARTIFACT_DIR_CANDIDATE_SEPARATOR = "、"
# 宿主 message 带进工具结果与日志前的长度上限。
ARTIFACT_HOST_MESSAGE_MAX_CHARS = 500
ARTIFACT_TRUNCATION_MARK = "…"

ARTIFACT_MSG_PATH_REQUIRED = "Error: artifact_report 需要 path。"
ARTIFACT_MSG_DENIED = (
    "Error: 路径不在允许访问范围内，未登记产出物: {path}。"
    "如果它是技能包资源，请先用 skill(action='copy_file') 复制到工作区，再登记复制后的路径。"
)
ARTIFACT_MSG_NEEDS_APPROVAL = (
    "Error: {code}: 路径在当前工作区之外，未登记产出物: {path}。"
    "原因：当前是受限访问范围，工作区外的文件要经用户确认才能展示给用户，产出物登记不会弹出确认。"
    "做法：把文件复制或另存到当前工作区内，再登记新路径；"
    "或请用户在应用里把它所在的文件夹打开为工作区（或切换到全局模式）后重试。"
)
ARTIFACT_MSG_NOT_FOUND = (
    "Error: {code}: 文件不存在，未登记产出物: {path}。"
    "请确认文件已经生成并写入完成后再登记，并核对路径拼写；相对路径按当前对话的工作目录解析。"
)
ARTIFACT_MSG_IS_DIRECTORY = "Error: {code}: 这是目录，请登记其中的具体文件: {path}。"
ARTIFACT_MSG_DIR_CANDIDATES = "目录第一层的候选文件（最多列 {limit} 个）：{names}。"
ARTIFACT_MSG_DIR_CANDIDATES_TRUNCATED = "目录里还有更多条目未列出。"
ARTIFACT_MSG_DIR_NO_CANDIDATES = "目录第一层没有可登记的文件；请先确认目标文件的位置。"
ARTIFACT_MSG_DIR_LIST_FAILED = "未能列出目录内容；请先用 grep(mode='files') 找到具体文件再登记。"
ARTIFACT_MSG_HOST_FAILED = (
    "Error: {code}: Host 未能登记产出物，文件未加入输出队列。原因: {message} (retryable={retryable})"
)
ARTIFACT_MSG_RECORDED = "产出物已登记: {label}\n路径: {stored_path}"
