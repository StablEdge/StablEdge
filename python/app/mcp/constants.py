"""本地 MCP 接入（sidecar 侧）的常量：网关路由、超时、命名、审批选项与输出预算。

设计见 ``docs/mode/本地MCP接入-完整设计.md`` §8.6、§10.5、§12。本包只做 HTTP 调用与结果
整理，不 import ``langchain*`` / ``langgraph*``；框架转接点是 ``app.agent.services.mcp_adapter``。
"""

from __future__ import annotations

# ---- 安全网关路由（sidecar → 宿主，只接受 sidecar 网关令牌） ----
ROUTE_MCP_INDEX = "/secure/mcp/index"
ROUTE_MCP_SEARCH = "/secure/mcp/search"
ROUTE_MCP_DESCRIBE = "/secure/mcp/describe"
ROUTE_MCP_CALL = "/secure/mcp/call"
ROUTE_MCP_CANCEL = "/secure/mcp/cancel"
ROUTE_MCP_PROGRESS = "/secure/mcp/progress"

# ---- 超时（秒） ----
MCP_INDEX_TIMEOUT_SECONDS = 5.0
MCP_SEARCH_TIMEOUT_SECONDS = 10.0
MCP_DESCRIBE_TIMEOUT_SECONDS = 10.0
#: 工具调用的 HTTP 等待上限；宿主自己的调用超时更短，超时由宿主发取消并回 LOCAL_MCP_TOOL_TIMEOUT。
MCP_CALL_TIMEOUT_SECONDS = 600.0
MCP_CANCEL_TIMEOUT_SECONDS = 5.0
MCP_PROGRESS_TIMEOUT_SECONDS = 2.0
#: 调用期间轮询宿主进度的间隔，也是 ``mcp_tool_progress`` 的限流：同一调用每秒最多 4 帧。
MCP_PROGRESS_POLL_SECONDS = 0.25
#: 服务器索引的进程内缓存时长：同一轮里 head、tool_search 反复取索引不重复打宿主。
MCP_INDEX_CACHE_TTL_SECONDS = 30.0
#: 宿主带 ``catalog_version`` 时的复核间隔：超过就重取并比对版本号，变了才换缓存（即时生效）。
MCP_INDEX_REVALIDATE_SECONDS = 1.0
#: ``/secure/mcp/index`` 响应里的目录版本号字段；缺失或不是非负整数时按旧宿主走 TTL。
MCP_INDEX_CATALOG_VERSION_KEY = "catalog_version"
#: 响应里在目录中却没进索引的服务器的运行态 ``[{name, state, error_code?, message?}]``；旧宿主没有。
MCP_INDEX_UNAVAILABLE_KEY = "unavailable"
#: 索引缓存按对话分桶；超过这么多对话时整体清空（进程内对话数远小于此）。
MCP_INDEX_CACHE_MAX_THREADS = 256
#: 宿主地址端口为 0 表示没有宿主（单测、未注入端口），网关直接视为不可用，不发请求。
GATEWAY_DISABLED_PORT = 0

# ---- 命名（§12.2） ----
MCP_TOOL_PREFIX = "mcp__"
MCP_NAME_SEPARATOR = "__"
MCP_TOOL_NAME_MAX_CHARS = 64
#: 白名单写法：``mcp:<server>/<tool>``、``mcp:<server>/*``（§10.6）。
MCP_ALLOWLIST_PREFIX = "mcp:"
MCP_ALLOWLIST_PATH_SEPARATOR = "/"
MCP_WILDCARD = "*"
#: 白名单命中的粒度，随调用透传给宿主：破坏性工具只认工具级命中。
ALLOWLIST_MATCH_TOOL = "tool"
ALLOWLIST_MATCH_SERVER = "server"

# ---- tool_search 结果（§12.1、§12.3） ----
KIND_FIELD = "kind"
KIND_BUILTIN = "builtin"
KIND_MCP = "mcp"
KIND_SKILL = "skill"
KIND_PLUGIN = "plugin"
SERVER_QUERY_PREFIX = "server:"
MCP_MAX_RESULTS_PER_SERVER = 5
MCP_SUMMARY_MAX_CHARS = 200
MCP_DESCRIPTION_MAX_CHARS = 2048
#: inputSchema 序列化后超过这个字节数只给顶层属性名（§12.3）。
MCP_SCHEMA_MAX_BYTES = 8 * 1024
MCP_INSTRUCTIONS_MAX_CHARS = 1000
ANNOTATIONS_SOURCE_SERVER = "server_reported"
#: 宿主明确说注解不是服务器自报（``annotations_self_reported: false``）时确认卡上的来源标注。
ANNOTATIONS_SOURCE_HOST = "host"
#: 契约里的工具注解键（宿主已把 MCP 的 ``readOnlyHint`` 等换成这些名字），其余键忽略。
ANNOTATION_KEYS: tuple[str, ...] = ("read_only", "destructive", "idempotent", "open_world")
#: 宿主标明注解是否为服务器自报（自报的注解不可信，只用于展示）。
ANNOTATIONS_SELF_REPORTED_KEY = "annotations_self_reported"

# ---- 服务器索引（§12.3、§12.5） ----
MCP_INDEX_LINE_MAX_CHARS = 80
#: 索引合计约 1,000 tokens；按 2 字符 / token 粗估（中英混排的保守值）。
MCP_INDEX_MAX_CHARS = 2000

# ---- 调用状态（宿主 /secure/mcp/call 的 status 字段） ----
CALL_STATUS_OK = "ok"
CALL_STATUS_ERROR = "error"
CALL_STATUS_APPROVAL_REQUIRED = "approval_required"
#: status=error 时的错误码字段（契约）；旧名 ``code`` 只做兆底兼容。
ERROR_CODE_KEY = "error_code"
LEGACY_ERROR_CODE_KEY = "code"
#: status=approval_required 时确认卡所在的字段（宿主 ``CallResponse::ApprovalRequired``）。
APPROVAL_CARD_KEY = "approval"
#: 宿主拒绝 / 出错时日志里记录的返回体摘要长度（脱敏后截断）。
MCP_HOST_BODY_LOG_MAX_CHARS = 300

# ---- /secure/mcp/call 请求体（宿主 ``CallRequest`` / ``Unattended`` / ``ApprovalDecision``） ----
#: 无人值守块 ``{mode, allowlist}``；有人值守时整个键省略（宿主是 ``Option<Unattended>``，不收布尔）。
CALL_UNATTENDED_KEY = "unattended"
UNATTENDED_MODE_KEY = "mode"
UNATTENDED_ALLOWLIST_KEY = "allowlist"
CALL_UNATTENDED_PROFILE_KEY = "unattended_profile"
CALL_ALLOWLIST_MATCH_KEY = "allowlist_match"
CALL_APPROVAL_KEY = "approval"

# ---- 审批（§10.5；经审批协议的 edits 回传，见 approval_choice） ----
APPROVAL_KIND_MCP_TOOL = "mcp_tool"
EDIT_KEY_DECISION = "mcp_decision"
EDIT_KEY_NOTE = "mcp_note"
MCP_EDIT_KEYS: frozenset[str] = frozenset({EDIT_KEY_DECISION, EDIT_KEY_NOTE})
EDIT_KEY_PREFIX = "mcp_"
DECISION_ONCE = "once"
DECISION_THREAD = "thread"
DECISION_ALWAYS_TOOL = "always_tool"
DECISION_ALWAYS_SERVER = "always_server"
DECISION_DENY = "deny"
DECISIONS: frozenset[str] = frozenset(
    {DECISION_ONCE, DECISION_THREAD, DECISION_ALWAYS_TOOL, DECISION_ALWAYS_SERVER, DECISION_DENY}
)
APPROVAL_NOTE_MAX_CHARS = 500
#: 确认卡上的工具定义变化 ``{previous, current}``（§10.4）；两侧只保留这些字段。
CHANGED_DIFF_KEY = "changed_diff"
CHANGED_DIFF_SIDES: tuple[str, ...] = ("previous", "current")
CHANGED_DIFF_FIELDS: tuple[str, ...] = ("title", "description", "input_schema", "output_schema", "annotations")

# ---- 结果整理（§8.6） ----
#: 进上下文的结果上限，约 25k tokens（≈100 KB 文本）。
MCP_RESULT_MAX_CHARS = 100_000
MCP_ERROR_TEXT_MAX_CHARS = 11_000
MCP_ERROR_TEXT_KEEP_CHARS = 5_000
RESULT_TAG = "mcp-result"

# ---- 图片块（落进对话附件目录后作为原生图片块注入，见 image_blocks） ----
#: 放行的 mime 与落盘扩展名；扩展名只从这张表取，服务器给的字符串不进路径。
MCP_IMAGE_MIME_EXTENSIONS: dict[str, str] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
}
#: 单张 / 单次调用的 base64 字符数与张数上限：与 image_payload_store 的 IMAGE_MAX_B64_BYTES、
#: TOTAL_IMAGE_BUDGET 和 view_image_constants.MAX_IMAGES_PER_INJECTION 同值（本包不 import 它们，测试校验）。
MCP_IMAGE_MAX_B64_CHARS = 5 * 1024 * 1024
MCP_IMAGE_TOTAL_B64_CHARS = 15_000_000
MCP_IMAGE_MAX_COUNT = 8

# ---- MCP 进度（事件名 ``mcp_tool_*`` 的真源在 ``app.agent.eventbus.names``；payload 见 docs/events.md） ----
#: 进度说明（服务器自报）的字符上限；与宿主 PROGRESS_MESSAGE_MAX_CHARS、前端 MCP_PROGRESS_MESSAGE_MAX_CHARS 一致。
MCP_PROGRESS_MESSAGE_MAX_CHARS = 120
#: finished 帧里「结果已被宿主截断」的标记（仅为 true 时携带）。
FINISHED_TRUNCATED_KEY = "truncated"
FINISH_STATUS_OK = "ok"
FINISH_STATUS_ERROR = "error"
FINISH_STATUS_DENIED = "denied"
FINISH_STATUS_CANCELLED = "cancelled"
