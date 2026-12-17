"""对话卡片只读镜像（待决面板全卡片入表方案 §5）的常量：取值与宿主 `thread_question::constants` 一致。

叶子模块，不 import 任何工具模块：确认门（`tool_permissions`）、提问卡（`ask_user_tool`）与发送队列都用它。
"""

from __future__ import annotations

#: `card_kind`：确认卡（审批 / 安全确认）与五类特殊提问卡；普通 ask_user 提问卡不带（宿主记 NULL）。
CARD_KIND_CONFIRM = "confirm"
CARD_KIND_CREDENTIAL = "credential"
CARD_KIND_SECRET_ENV = "secret_env"
CARD_KIND_LOGIN_STATE = "login_state"
CARD_KIND_SHARE = "share"
#: Q314「接入本对话」插件卡（用户 11-22 定入问题面板）。
CARD_KIND_PLUGIN_ACTIVATION = "plugin_activation"

#: `source_kind`：确认卡记 `agent_confirm`，其余卡记 `agent_card`。
SOURCE_KIND_AGENT_CONFIRM = "agent_confirm"
SOURCE_KIND_AGENT_CARD = "agent_card"

#: `phase`：卡片弹出 / 已结算。
PHASE_OPEN = 1
PHASE_SETTLED = 2

#: 结算结局（`outcome`）与作废原因（`void_reason`），二者恰有其一。
OUTCOME_APPROVED = "approved"
OUTCOME_REJECTED = "rejected"
OUTCOME_ANSWERED = "answered"
OUTCOME_SAVED = "saved"
VOID_REASON_CARD_TIMEOUT = "card_timeout"
VOID_REASON_CARD_CANCELLED = "card_cancelled"
VOID_REASON_TURN_INTERRUPTED = "turn_interrupted"
#: 终端前端画不出这张卡，回了 `ack_unsupported.FRONTEND_UNSUPPORTED` 标记（「终端不支持」，不是拒绝或作答）。
VOID_REASON_FRONTEND_UNSUPPORTED = "frontend_unsupported"

#: 标题与摘要的字符上限（宿主再截一次）；`action_name` 作摘要时的上限。
MIRROR_TITLE_MAX_CHARS = 80
MIRROR_SUMMARY_MAX_CHARS = 120
ACTION_NAME_SUMMARY_MAX_CHARS = 80

#: 每个事件循环一条发送队列的容量；满了丢弃并记 warn（镜像是旁路）。
MIRROR_QUEUE_CAP = 256
#: 卡片 id → 宿主记录 id 的映射容量（ask_user 镜像中止时据此作废记录）。
MIRROR_RECORD_MAP_CAP = 256
#: `question_card_mirror` 单次发送的等待上限与失败后的重试次数。
CARD_MIRROR_SEND_TIMEOUT_SECONDS = 2.0
CARD_MIRROR_RETRY_MAX = 1

#: 宿主路由 `/secure/question/card_mirror` 对应的 `RustSecurityProxy` 方法名。
PROXY_CARD_MIRROR = "question_card_mirror"

#: 浏览器登录态选择卡的卡片内问题 id（`browser_tool._resolve_login_choice`）。
LOGIN_STATE_QUESTION_ID = "login_state"

#: 提问卡问题里取摘要用的白名单字段（不读作答内容，不读备注 / 正文）。
QUESTION_FIELD_ID = "id"
QUESTION_FIELD_INPUT_KIND = "input_kind"
QUESTION_FIELD_DOMAIN = "domain"
QUESTION_FIELD_NAMES = "names"
QUESTION_FIELD_HOST = "host"
QUESTION_FIELD_SITE = "site"
QUESTION_FIELD_PLUGIN_NAME = "plugin_name"

#: 确认卡摘要的白名单字段：`mcp` 卡的服务器 / 工具，插件 Worker 的 worker / 方法，改文件卡的路径。
MCP_EVENT_FIELD = "mcp"
MCP_FIELD_SERVER = "server"
MCP_FIELD_TOOL = "tool"
PLUGIN_FIELD_WORKER_ID = "worker_id"
PLUGIN_FIELD_METHOD = "method"
FILE_FIELD_PATH = "path"
EVENT_FIELD_KIND = "kind"
#: 安装审批卡（`ability_install`，mcp_install / cli_install）只读 subject 与条目名；不读 command / args /
#: env_names / source / risk。取值与 `app.install_approval.constants.KEY_*` 一致（测试对齐）。
INSTALL_FIELD_SUBJECT = "subject"
INSTALL_FIELD_ITEMS = "items"
INSTALL_FIELD_NAME = "name"
#: 安装卡摘要最多列几个条目名；超出时在末尾注明总数。
INSTALL_SUMMARY_MAX_ITEMS = 3
INSTALL_SUMMARY_MORE_TEMPLATE = "{names} 等 {total} 项"

#: 摘要拼接：列表项之间、两段之间、「对象.方法」之间。
SUMMARY_LIST_SEPARATOR = ", "
SUMMARY_PART_SEPARATOR = " · "
SUMMARY_TARGET_JOINER = "."
#: 摘要里的人名 / 条目名之间用顿号（安装审批卡条目名；转发卡收件人同一常量）。
SUMMARY_NAME_SEPARATOR = "、"
