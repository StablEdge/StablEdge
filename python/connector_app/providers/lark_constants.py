"""飞书 provider 的接口路径、平台错误码与我们上报的错误码。

平台错误码按 docs 复核过的含义分组；我们上报的码登记在 docs/error-codes.md §22.4。
"""

API_ROOT = "https://open.feishu.cn/open-apis"

# --- 接口路径（都挂在 API_ROOT 下） ---
PATH_TOKEN = "/auth/v3/tenant_access_token/internal"
PATH_BOT_INFO = "/bot/v3/info"
PATH_MESSAGES = "/im/v1/messages"
#: 回复接口 = PATH_MESSAGES + "/<message_id>" + 这个后缀。
REPLY_SUFFIX = "/reply"
SEND_QUERY = "?receive_id_type=chat_id"

# --- 列表接口（会话历史）参数 ---
CONTAINER_CHAT = "chat"
SORT_ASC = "ByCreateTimeAsc"
HISTORY_PAGE_SIZE = 50

#: 飞书 uuid（请求去重键）的长度上限；超过的部分截掉。
UUID_MAX_CHARS = 50

# --- 发送者 ---
SENDER_TYPE_USER = "user"
SENDER_TYPE_APP = "app"
ID_TYPE_APP = "app_id"
ID_TYPE_OPEN = "open_id"
CHAT_TYPE_DM = "p2p"
PEER_TYPE_DM = "dm"
PEER_TYPE_GROUP = "group"

# --- 平台业务码 ---
#: 缺权限（与 issues/intake/sources/constants.rs 的 FS_PERMISSION_CODES 同一组）。
PERMISSION_CODES = frozenset({99_991_672, 99_991_679, 230_027})
#: 频率限制（另有 HTTP 429）：230020 消息频控，99991400 开放平台通用频控。发送与补拉共用。
RATE_LIMIT_CODES = frozenset({230_020, 99_991_400})
#: 发送被限流时原地等这么久再试一次；仍被限流就回 retryable 失败，交宿主 outbox 稍后重试。
SEND_RATE_LIMIT_BACKOFF_SECONDS = 1.0
#: 保密群：不允许读历史。
SECRET_CHAT_CODE = 231_203
#: 机器人不在这个群里（列表接口与发送接口同码）。
BOT_NOT_IN_CHAT_CODE = 230_002
#: 回复接口说这条原消息回复不了时，改走普通发送（带同一个 uuid）：
#: 230011 原消息已撤回；230110 原消息已删除；230050 原消息对机器人不可见；230111 原消息已被定时删除。
#: 230071 / 230072 是话题回复的拒绝码，飞书只在请求带 ``reply_in_thread=true`` 时返回；我们调
#: ``/reply`` 不传这个参数（协议里的 ``message.reply_in_thread`` 指"挂在原消息下"，不是话题），
#: 正常不会遇到，留着只为飞书改行为时仍能降级而不是丢消息。
REPLY_FALLBACK_CODES = frozenset({230_011, 230_110, 230_050, 230_111, 230_071, 230_072})
HTTP_TOO_MANY_REQUESTS = 429
HTTP_SERVER_ERROR = 500

# --- 我们上报的错误码（docs/error-codes.md §22.4） ---
AUTH_FAILED = "CHANNEL_PROVIDER_LARK_AUTH_FAILED"
BOT_INFO_FAILED = "CHANNEL_PROVIDER_LARK_BOT_INFO_FAILED"
BACKFILL_SCOPE_MISSING = "CHANNEL_PROVIDER_LARK_BACKFILL_SCOPE_MISSING"
BACKFILL_RATE_LIMITED = "CHANNEL_PROVIDER_LARK_BACKFILL_RATE_LIMITED"
BACKFILL_SECRET_CHAT = "CHANNEL_PROVIDER_LARK_BACKFILL_SECRET_CHAT"
BACKFILL_FAILED = "CHANNEL_PROVIDER_LARK_BACKFILL_FAILED"
#: 补拉的会话里没有本机器人：不可重试，需先把机器人拉进群（设置页文案由宿主负责）。
BACKFILL_BOT_NOT_IN_CHAT = "CHANNEL_PROVIDER_LARK_BACKFILL_BOT_NOT_IN_CHAT"
#: 连接器内部（不上报）：机器人发来的消息里找不到 app_id，无法按 app_id 记 actor。
BOT_SENDER_UNMAPPED = "CHANNEL_PROVIDER_LARK_BOT_SENDER_UNMAPPED"
SELF_MESSAGE = "CHANNEL_PROVIDER_SELF_MESSAGE"
PAYLOAD_INVALID = "CHANNEL_PROVIDER_PAYLOAD_INVALID"

# --- 取机器人身份的重试节奏（秒）：先快后慢，全部失败后转入低频重试 ---
BOT_INFO_RETRY_DELAYS = (1.0, 5.0, 30.0)
BOT_INFO_SLOW_RETRY_SECONDS = 600.0
