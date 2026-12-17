"""plugin_worker 工具出错时交给模型的错误摘要所用常量。

错误码与 HTTP 状态的对应关系镜像宿主 ``security/server/routes/plugin_worker.rs`` 的 ``worker_status``；
``PLUGIN_WORKER_REMOTE_ERROR`` / ``ERROR_DETAIL_SEPARATOR`` 与 ``global_worker/codes.rs`` 同值。
"""

from __future__ import annotations

#: 交给模型的摘要（脱敏后）最多保留的字符数。
WORKER_ERROR_SUMMARY_MAX_CHARS = 300
#: 脱敏前先截到这个长度，限制正则开销；远大于摘要上限，截断处残留的半截凭据不会进入摘要。
WORKER_ERROR_SCAN_MAX_CHARS = 8192
WORKER_ERROR_TRUNCATED_SUFFIX = "…"

#: 高熵串判定：长度下限与每字符香农熵下限（bits）。
HIGH_ENTROPY_MIN_LENGTH = 32
HIGH_ENTROPY_MIN_BITS_PER_CHAR = 3.5

REDACTED_TOKEN = "[REDACTED]"
REDACTED_JWT = "[REDACTED_JWT]"
REDACTED_COOKIE = "[REDACTED_COOKIE]"
REDACTED_PHONE = "[PHONE_REDACTED]"
REDACTED_SECRET = "[REDACTED_SECRET]"

#: 宿主远端错误前缀与分隔符（``global_worker/codes.rs``）。
PLUGIN_WORKER_REMOTE_ERROR = "PLUGIN_WORKER_REMOTE_ERROR"
ERROR_DETAIL_SEPARATOR = ":"
#: 没有响应体可解析（连接失败、超时、非 HTTP 异常）时的错误码。
PLUGIN_WORKER_INVOKE_FAILED = "PLUGIN_WORKER_INVOKE_FAILED"
#: 网关响应体中的字段名。
GATEWAY_ERROR_FIELD = "error"
GATEWAY_CODE_FIELD = "code"

CATEGORY_PLUGIN_ERROR = "plugin_error"
CATEGORY_DENIED = "denied"
CATEGORY_UNAUTHORIZED = "unauthorized"
CATEGORY_NOT_FOUND = "not_found"
CATEGORY_TIMEOUT = "timeout"
CATEGORY_INVALID_REQUEST = "invalid_request"
CATEGORY_HOST_ERROR = "host_error"
CATEGORY_TRANSPORT = "transport"

HTTP_STATUS_CATEGORIES: dict[int, str] = {
    400: CATEGORY_INVALID_REQUEST,
    401: CATEGORY_UNAUTHORIZED,
    403: CATEGORY_DENIED,
    404: CATEGORY_NOT_FOUND,
    504: CATEGORY_TIMEOUT,
}

#: 本轮没有宿主签发的插件绑定（插件没接入本对话）且调用方没带 plugin_id 时的回执。
#: 带 plugin_id 时改走 `plugin_activation_card`：弹「接入本对话」卡片（Q314 B 方案）。
PLUGIN_NOT_BOUND_MESSAGE = (
    "Error: 插件还没接入本对话，请在顶栏『插件』菜单把该插件接入本对话后再调用。"
    "如果你知道目标插件的 id（插件 Skill 里有），重新调用时带上 plugin_id 参数，"
    "可以向用户弹出「接入本对话」卡片。"
)

#: 宿主拦下了 Agent 调用宿主专用方法（manifest ``workers[].host_only_methods``）时的错误码，
#: 与 ``src-tauri/src/plugin_worker/codes.rs`` 同值。拦截只在宿主做，这里只补一句提示。
PLUGIN_WORKER_HOST_ONLY_METHOD = "PLUGIN_WORKER_HOST_ONLY_METHOD"
HOST_ONLY_METHOD_HINT = (
    "This method is reserved for the Host (e.g. control.*) and cannot be called by the Agent; "
    "do not retry it. If the plugin is paused, tell the user to click Continue on the card in the chat."
)

WORKER_ERROR_MESSAGE_PREFIX = "Error: plugin worker invocation failed: "
WORKER_ERROR_LOG_MESSAGE = "plugin worker invocation failed code=%s category=%s status=%s rpc_code=%s summary=%s"

# ---------------------------------------------------------------------------
# Q314「接入本对话」卡片（B 方案：点「接入」后从下一条消息开始生效）
# ---------------------------------------------------------------------------

#: 卡片种类：与 `ask_user_tool.INPUT_KIND_PLUGIN_ACTIVATION`、前端卡片分支同值。
INPUT_KIND_PLUGIN_ACTIVATION = "plugin_activation"
#: 卡片只认这三个确认标记作答（`plugin_activation_card` 导入时登记进 `ask_user_tool._ACK_ONLY_MARKERS`）。
PLUGIN_ACTIVATED = "plugin_activated"
PLUGIN_DECLINED = "plugin_declined"
#: 本电脑模式未授权的卡：主按钮是「去设置授权」，点了只回这个标记，不接入。
PLUGIN_GRANT_OPENED = "plugin_grant_opened"

#: 宿主 `/secure/plugin/activation/check` 的判定值，与 `plugin/thread_activation.rs` 同值。
ACTIVATION_STATUS_READY = "ready"
ACTIVATION_STATUS_NOT_ACTIVATABLE = "not_activatable"
ACTIVATION_STATUS_NEEDS_LOCAL_GRANT = "needs_local_grant"
ACTIVATION_STATUS_MOBILE_RELAXED = "mobile_relaxed"

#: 渠道（IM）对话的 thread_id 前缀，与宿主 `channel_thread_plugins.rs` 同值。
#: IM 不弹卡，保留 `!p` 命令接入。
CHANNEL_THREAD_PREFIX = "channel-"
