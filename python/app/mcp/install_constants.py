"""Agent 安装本地 MCP（W3 mcp_install）的常量：工具名、动作、网关路由、超时与缓存上限。

单独成文件：``app.mcp.constants`` 属于 W2 的改动面，install 不往里加东西。
"""

from __future__ import annotations

from app.mcp.errors import (
    LOCAL_MCP_CONFIG_INVALID,
    LOCAL_MCP_POLICY_BLOCKED,
    LOCAL_MCP_SERVER_FAULTED,
    LOCAL_MCP_TRANSPORT_UNSUPPORTED,
    LOCAL_MCP_UNTRUSTED,
)

MCP_INSTALL_TOOL_NAME = "mcp_install"
ACTION_PREVIEW = "preview"
ACTION_COMMIT = "commit"

# ---- 安全网关路由（sidecar → 宿主，只接受 sidecar 网关令牌） ----
ROUTE_MCP_INSTALL_PREVIEW = "/secure/mcp/install/preview"
ROUTE_MCP_INSTALL_COMMIT = "/secure/mcp/install/commit"
#: Q359：弹卡前登记宿主审批票据（宿主 ``routes/mcp_install_approval.rs``）；超时同上。
ROUTE_MCP_INSTALL_APPROVAL = "/secure/mcp/install/approval"

#: preview 只解析不启动；commit 只写 user.db。都很快，超时给足即可。
MCP_INSTALL_TIMEOUT_SECONDS = 15.0

#: 预览结果的进程内缓存（commit 时组卡用）；超过上限淘汰最老的一条。宿主票据 10 分钟过期。
PREVIEW_CACHE_MAX = 64
PREVIEW_CACHE_TTL_SECONDS = 600.0

#: 模型把 ``mcp_servers`` 误编码成 JSON 字符串时允许的最大长度。
MCP_SERVERS_JSON_MAX_CHARS = 64 * 1024

#: 宿主响应外层（``status`` 标签）。
INSTALL_STATUS_KEY = "status"
INSTALL_STATUS_OK = "ok"
INSTALL_STATUS_ERROR = "error"

#: commit 请求体里的用户选择（与宿主 ``InstallDecision`` 一致，只有这两个）。
INSTALL_DECISION_ONCE = "once"
INSTALL_DECISION_DENY = "deny"

# ---- commit 后有界等待所写服务器可用（``app.mcp.install_ready``） ----
#: 总等待上限：用户在卡上点「信任并启用」+ 冷启动拉工具，超过就按「还没启用」回执。
MCP_INSTALL_READY_MAX_WAIT_SECONDS = 120.0
#: 等待期间单次 ``/secure/mcp/index`` 的超时：宿主会现场冷启动刚启用的服务器（npx / uvx 常超过
#: 常规索引的 ``MCP_INDEX_TIMEOUT_SECONDS``），这里放长；实际取值不超过剩余总时长。
MCP_INSTALL_READY_INDEX_TIMEOUT_SECONDS = 30.0
#: 两次轮询之间的间隔：从首个间隔起每次乘以退避系数，封顶到最大间隔。
MCP_INSTALL_READY_POLL_INITIAL_SECONDS = 1.0
MCP_INSTALL_READY_POLL_MAX_SECONDS = 5.0
MCP_INSTALL_READY_POLL_BACKOFF = 1.5

# ---- 等待期间的终态判定（宿主索引 ``unavailable[]``：在目录里却没进索引的服务器及其运行态） ----
#: 运行态取值与宿主 ``McpServerStatus``（snake_case）一致。
MCP_SERVER_STATE_FAULTED = "faulted"
MCP_SERVER_STATE_STARTING = "starting"
MCP_SERVER_STATE_BACKOFF = "backoff"
#: 声明了 OAuth 的远程服务器还没登录 / 登录失效：要用户在设置页登录，等也不会好。
MCP_SERVER_STATE_NEEDS_AUTH = "needs_auth"
#: 中间态：启动中、退避等重试，继续等。
MCP_INSTALL_READY_WAITING_STATES = frozenset({MCP_SERVER_STATE_STARTING, MCP_SERVER_STATE_BACKOFF})
#: 终态：已标故障（宿主连续启动失败后不再自动重试，要用户到设置里重新连接），或需要登录。
MCP_INSTALL_READY_TERMINAL_STATES = frozenset({MCP_SERVER_STATE_FAULTED, MCP_SERVER_STATE_NEEDS_AUTH})
#: 终态错误码：启动前就被拒（配置无效、未信任、策略拦截、传输不支持），重试也不会好。
MCP_INSTALL_READY_TERMINAL_CODES = frozenset(
    {
        LOCAL_MCP_SERVER_FAULTED,
        LOCAL_MCP_CONFIG_INVALID,
        LOCAL_MCP_UNTRUSTED,
        LOCAL_MCP_POLICY_BLOCKED,
        LOCAL_MCP_TRANSPORT_UNSUPPORTED,
    }
)
#: 回执里每条失败原因的字符上限（宿主说明可能带 stderr 摘要）。
MCP_INSTALL_READY_REASON_MAX_CHARS = 600

# ---- commit 成功回执（给模型看；``{servers}`` 为逗号分隔的服务器名，``{name}`` 为单个服务器名） ----
INSTALL_RECEIPT_NOTE_KEY = "note"
INSTALL_RECEIPT_ENABLED_KEY = "enabled"
INSTALL_RECEIPT_AVAILABLE_KEY = "available_now"
INSTALL_RECEIPT_PENDING_KEY = "not_enabled_yet"
INSTALL_RECEIPT_HOW_TO_USE_KEY = "how_to_use"
INSTALL_RECEIPT_WRITTEN_KEY = "written"
#: 已启用却起不来的服务器 ``[{name, state, error_code, reason}]``；没有时不带。
INSTALL_RECEIPT_FAILED_KEY = "failed_to_start"
INSTALL_RECEIPT_NAMES_SEPARATOR = ", "
#: 每个服务器的调用方式（tool_search 的 ``server:`` 前缀见 ``app.mcp.constants.SERVER_QUERY_PREFIX``）。
INSTALL_HOW_TO_USE_TEMPLATE = 'tool_search "server:{name}" → call_deferred_tool'
#: 等到了：所写服务器都已启用并出现在服务器索引里。
INSTALL_NOTE_READY = (
    "Servers {servers} are enabled and available now. Call them in your next step in this same turn: "
    'tool_search "server:<name>" → call_deferred_tool.'
)
#: 没等到（超时或宿主取不到索引）：还没启用，用户启用后本轮即可直接调用。
INSTALL_NOTE_NOT_READY = (
    "Servers {servers} were written but are not enabled yet. Ask the user to click 'Trust and enable' "
    "(信任并启用) on the install card in this conversation, or enable them in Abilities › MCP. "
    "Once enabled they can be called directly in this same turn, no new turn or conversation needed: "
    'tool_search "server:<name>" → call_deferred_tool. Do not end the turn because of this.'
)
#: 提前结束：所写服务器都已可用或进入终态（已标故障 / 配置无效 / 未信任等），至少一个起不来。
#: ``{reasons}`` 为 ``名字 (状态, 错误码): 说明`` 用分号连接。
INSTALL_NOTE_FAILED = (
    "Servers {servers} were written and enabled but cannot start, so waiting stopped early: {reasons}. "
    "Tell the user the reason. They can fix the config or reconnect the connector in Abilities › MCP "
    "(连接器); do not retry the same configuration."
)
INSTALL_REASON_TEMPLATE = "{name} ({state}, {error_code}): {message}"
INSTALL_REASONS_SEPARATOR = "; "
#: 等待中用户停止了本轮：已写入、还没启用；启用后可直接调用。
INSTALL_NOTE_CANCELLED = (
    "Servers {servers} were written but are not enabled yet; waiting stopped because the run was stopped. "
    'After the user enables them they can be called directly: tool_search "server:<name>" → call_deferred_tool.'
)
