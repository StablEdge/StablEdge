CREATIVE_IMAGE_TOOL_NAME = "creative_image"

MAX_REFERENCE_IMAGES = 14
#: 一次最多出几张：团队版跟 DAB 生图代理走 15；Me 走本地模型核心，核心生图接口 n ≤ 10
#: （MH 12-07 定，第二段对齐稿 §2.12）。
MAX_IMAGE_COUNT_TEAM = 15
MAX_IMAGE_COUNT_ME = 10
MAX_REFERENCE_BYTES = 20 * 1024 * 1024
MAX_REFERENCE_TOTAL_BYTES = 100 * 1024 * 1024
MAX_RESULT_BYTES = 20 * 1024 * 1024
#: Me 走进程内的 MH 组件：参考图总量、单张结果图的上限以组件为准（MH 12-11 定）。
MAX_REFERENCE_TOTAL_BYTES_ME = 64 * 1024 * 1024
MAX_RESULT_BYTES_ME = 50 * 1024 * 1024
#: 客户端轮询总超时：上游单次调用最多 900 秒；整个任务在 worker 层最多 1020 秒
#: （含连接、429、5xx 重试），排队时间另算。因此与网关任务锁 TTL 对齐取 1200 秒，
#: 确保先拿到网关的终态结果（如 PROVIDER_TIMEOUT），而不是客户端先放弃并取消任务。
POLL_TIMEOUT_SECONDS = 1200
#: Me 走组件：模型 timeout_seconds 可配到 1800 秒，组件 worker 兜底 1860 秒（MH 12-11）；同一个道理，
#: 客户端再多等 60 秒，先拿到组件的终态，不把还在正常跑的任务取消掉。
POLL_TIMEOUT_SECONDS_ME = 1920
#: 轮询间隔：从 1s 起每次加 0.5s，封顶 5s；整体仍受 POLL_TIMEOUT_SECONDS 约束。
POLL_INITIAL_DELAY_SECONDS = 1.0
POLL_DELAY_STEP_SECONDS = 0.5
POLL_MAX_DELAY_SECONDS = 5.0
POLL_REQUEST_TIMEOUT_SECONDS = 30
#: DAB 声明可重试的暂时不可用（如重启中、上游抖动）：轮询时退避重试，不当作任务失败。
HTTP_SERVICE_UNAVAILABLE = 503
RETRYABLE_FIELD = "retryable"
TERMINAL_STATUSES = frozenset({"succeeded", "failed", "canceled"})
#: 网关上游生图超时（http_status_code=504）：不计费，但请求可能已到达上游，客户端不得自动重试。
PROVIDER_TIMEOUT = "PROVIDER_TIMEOUT"
PROVIDER_TIMEOUT_MESSAGE = "图片生成超时，请稍后重试。"
#: 给模型看的提示：避免模型自行重复调用产生重复的上游请求。
PROVIDER_TIMEOUT_NO_RETRY_HINT = (
    f"请勿自动再次调用 {CREATIVE_IMAGE_TOOL_NAME}，请告知用户本次生成超时，由用户决定是否重试。"
)
#: 生图超时的统一错误文本：网关 PROVIDER_TIMEOUT 与桌面端轮询超时共用这一份；
#: 外层会再包一层「Error: 生图失败: ...」，这里不要再加前缀。
IMAGE_TIMEOUT_ERROR = f"{PROVIDER_TIMEOUT_MESSAGE}{PROVIDER_TIMEOUT_NO_RETRY_HINT}"
#: DAB 个人生图预检（提交、上传参考图）：可用余额 <= 0 时回 402，``detail.code`` 为下面这个码。
HTTP_PAYMENT_REQUIRED = 402
ERROR_CODE_FIELD = "code"
PERSONAL_BALANCE_INSUFFICIENT = "PERSONAL_BALANCE_INSUFFICIENT"
#: 余额不足时的工具结果。文本里保留业务码原文：桌面生图卡片靠它显示「去充值」
#: （前端 ``PERSONAL_BALANCE_INSUFFICIENT_CODE`` 同值，两边同改）；后半句让模型不要自己重试。
PERSONAL_BALANCE_INSUFFICIENT_MESSAGE = (
    f"个人账户余额不足（{PERSONAL_BALANCE_INSUFFICIENT}）。"
    f"请勿自动再次调用 {CREATIVE_IMAGE_TOOL_NAME}，请告知用户充值后再试。"
)
#: 企业生图：公司钱包用完时 DAB 同样回 402（P-037）。不是个人余额，工具结果不提充个人钱包。
COMPANY_BALANCE_INSUFFICIENT = "COMPANY_BALANCE_INSUFFICIENT"
COMPANY_BALANCE_INSUFFICIENT_MESSAGE = (
    f"公司余额不足（{COMPANY_BALANCE_INSUFFICIENT}）。"
    f"请勿自动再次调用 {CREATIVE_IMAGE_TOOL_NAME}，请告知用户联系管理员给公司充值。"
)
#: 同一预检：个人生图要求实名，UB 报未实名时回 403，``detail.code`` 为下面这个码。
HTTP_FORBIDDEN = 403
REAL_NAME_REQUIRED = "REAL_NAME_REQUIRED"
#: 未实名时的工具结果。保留业务码原文：桌面生图卡片靠它显示「去实名」
#: （前端 ``REAL_NAME_REQUIRED_TOOL_CODE`` 同值，两边同改）；后半句让模型不要自己重试。
REAL_NAME_REQUIRED_MESSAGE = (
    f"个人账号还没有完成实名认证（{REAL_NAME_REQUIRED}）。"
    f"请勿自动再次调用 {CREATIVE_IMAGE_TOOL_NAME}，请告知用户完成实名后再试。"
)
#: 生图产物在对话工作目录下的子目录：项目对话落项目根，全局对话落全局项目目录。
GENERATED_IMAGES_DIR = "generated-images"
#: 拿不到工作目录时退回的对话私有产物子目录 `<conversations_dir>/<thread_id>/out`
#: （与宿主 `agent_output::manifest::OUT_DIR` 同值；历史对话的旧图都在这里）。
CONVERSATION_OUT_DIR = "out"
#: 宿主 `/secure/path/classify` 放行时的 decision 值（与 Rust `PathDecision::Allow` 的线上取值一致）。
PATH_DECISION_ALLOW = "allow"
ALLOWED_MIME_TYPES = frozenset({"image/png", "image/jpeg", "image/webp", "image/gif"})
EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
}

__all__ = [
    "ALLOWED_MIME_TYPES",
    "COMPANY_BALANCE_INSUFFICIENT",
    "COMPANY_BALANCE_INSUFFICIENT_MESSAGE",
    "CONVERSATION_OUT_DIR",
    "CREATIVE_IMAGE_TOOL_NAME",
    "ERROR_CODE_FIELD",
    "EXTENSIONS",
    "GENERATED_IMAGES_DIR",
    "HTTP_FORBIDDEN",
    "HTTP_PAYMENT_REQUIRED",
    "HTTP_SERVICE_UNAVAILABLE",
    "IMAGE_TIMEOUT_ERROR",
    "MAX_IMAGE_COUNT_ME",
    "MAX_IMAGE_COUNT_TEAM",
    "MAX_REFERENCE_BYTES",
    "MAX_REFERENCE_IMAGES",
    "MAX_REFERENCE_TOTAL_BYTES",
    "MAX_REFERENCE_TOTAL_BYTES_ME",
    "MAX_RESULT_BYTES",
    "MAX_RESULT_BYTES_ME",
    "PATH_DECISION_ALLOW",
    "PERSONAL_BALANCE_INSUFFICIENT",
    "PERSONAL_BALANCE_INSUFFICIENT_MESSAGE",
    "POLL_DELAY_STEP_SECONDS",
    "POLL_INITIAL_DELAY_SECONDS",
    "POLL_MAX_DELAY_SECONDS",
    "POLL_REQUEST_TIMEOUT_SECONDS",
    "POLL_TIMEOUT_SECONDS",
    "POLL_TIMEOUT_SECONDS_ME",
    "PROVIDER_TIMEOUT",
    "PROVIDER_TIMEOUT_MESSAGE",
    "PROVIDER_TIMEOUT_NO_RETRY_HINT",
    "REAL_NAME_REQUIRED",
    "REAL_NAME_REQUIRED_MESSAGE",
    "RETRYABLE_FIELD",
    "TERMINAL_STATUSES",
]
