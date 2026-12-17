"""主模型自动兜底切换与断网轮询的常量（单一真源）。

``constants.py`` 已超常量文件上限，这一组独立成文件。事件名与 ``app.api.agent.sse.SSE``
里的 wire 名逐字一致，前端 ``SSE_AGENT_EVENT`` 同步登记。
"""

from __future__ import annotations

from typing import Final

# 自定义事件（stream_routes 原样翻译为同名 SSE 帧；子代理自动加 worker_ 前缀）。
# 真源在 ``app.agent.eventbus.names``；旧位置转导出，0.4.7 删。
from app.agent.eventbus.names import CUSTOM_EVENT_MODEL_FAILOVER as CUSTOM_EVENT_MODEL_FAILOVER
from app.agent.eventbus.names import CUSTOM_EVENT_NETWORK_RESTORED as CUSTOM_EVENT_NETWORK_RESTORED
from app.agent.eventbus.names import CUSTOM_EVENT_NETWORK_WAIT as CUSTOM_EVENT_NETWORK_WAIT
from app.agent.llm_retry_codes import CODE_UPSTREAM_TOOL_CALL_INVALID
from app.agent.skill_result_constants import CODE_SKILL_RESULT_RETRY_FAILED, CODE_SKILL_RESULT_UNLOCATABLE

# ---------------------------------------------------------------------------
# 切换原因（model_failover payload.reason；前端按它选文案）
# ---------------------------------------------------------------------------
FAILOVER_REASON_TRANSIENT_EXHAUSTED: Final = "transient_exhausted"
FAILOVER_REASON_RATE_LIMITED: Final = "rate_limited"
FAILOVER_REASON_MODEL_UNAVAILABLE: Final = "model_unavailable"
FAILOVER_REASON_CONTEXT_OVERFLOW: Final = "context_overflow"
#: 该模型的服务额度已用尽（DAB ``PROVIDER_QUOTA_EXHAUSTED``，上游 402）：换模型，不原样重试。
FAILOVER_REASON_QUOTA_EXHAUSTED: Final = "quota_exhausted"
#: 不是故障切换：粘滞期间回试主模型成功，从兜底模型切回主模型（``primary_recheck``）。
FAILOVER_REASON_PRIMARY_RESTORED: Final = "primary_restored"

#: 一次节点调用内最多切换几次兜底模型；用尽后按原模型的失败路径抛出。
MAX_MODEL_FAILOVERS: Final = 3
#: 设置页兜底链最多保存的模型数。
MAX_FALLBACK_CHAIN_LENGTH: Final = 10

# ---------------------------------------------------------------------------
# 错误分类表（DAB / 网关稳定码，大写比较）
# ---------------------------------------------------------------------------
RATE_LIMIT_CODES: Final = frozenset({"PROVIDER_RATE_LIMITED", "QUOTA_EXHAUSTED", "PROVIDER_KEY_UNAVAILABLE"})
MODEL_UNAVAILABLE_CODES: Final = frozenset({"MODEL_NOT_CALLABLE", "MODEL_NOT_FOUND", "MODEL_NOT_AVAILABLE"})
#: 模型服务额度用尽（与账号月度额度 ``QUOTA_EXHAUSTED`` 不同：只是这个模型用不了，换模型即可）。
QUOTA_EXHAUSTED_FAILOVER_CODES: Final = frozenset({"PROVIDER_QUOTA_EXHAUSTED"})
#: 模型已下架 / 不可调用且没有可接替的候选时，sidecar 结束这一轮用的稳定码（登记 docs/error-codes.md）；
#: 前端据此提示「请换一个」并列出候选按钮。它本身不再触发切换。
CODE_MODEL_UNAVAILABLE_NO_FALLBACK: Final = "MODEL_UNAVAILABLE_NO_FALLBACK"
CONTEXT_OVERFLOW_CODES: Final = frozenset({"CONTEXT_TIER_LIMIT_EXCEEDED", "CONTEXT_LENGTH_EXCEEDED"})
#: 换模型也解决不了、或换模型会掩盖安全/鉴权问题的码：一律不切换。
NO_FAILOVER_CODES: Final = frozenset(
    {
        "DESKTOP_TOKEN_EXPIRED",
        "DESKTOP_TOKEN_INVALID",
        "DESKTOP_SESSION_REVOKED",
        "PROVIDER_AUTH_FAILED",
        "AGENT_ACCESS_DENIED",
        "DESKTOP_PRODUCT_DISABLED",
        # P-037：公司钱包用完，换哪个模型都要扣公司的钱。
        "COMPANY_BALANCE_INSUFFICIENT",
        "SKILL_PROTECTED_CONTENT_LEAK",
        "INVALID_TOOL_HISTORY",
        "VALIDATION_ERROR",
        "VALIDATION_UNSUPPORTED_FIELD",
        "UNSUPPORTED_CONTENT_BLOCK_TYPE",
        "UNSUPPORTED_MEDIA_TYPE",
        "FILE_ID_NOT_SUPPORTED",
        # Q279：Skill 结果被拒后结束这一轮的本地码；换模型发的是同一份历史，同样会被拒。
        CODE_SKILL_RESULT_RETRY_FAILED,
        CODE_SKILL_RESULT_UNLOCATABLE,
        # 模型偶发吐出无名工具调用：原模型重试一次即止，交给用户手动重试，不切兜底模型。
        CODE_UPSTREAM_TOOL_CALL_INVALID,
        # 已经是「没有候选」的终局，不再换。
        CODE_MODEL_UNAVAILABLE_NO_FALLBACK,
    }
)
NO_FAILOVER_CODE_PREFIXES: Final = ("DESKTOP_TOKEN_", "VALIDATION_", "IDEMPOTENCY_", "COMPANY_SCOPE_")
NO_FAILOVER_CATEGORIES: Final = frozenset({"protected_content_leak", "dab_prompt_cache_conflict"})
HTTP_STATUS_UNAUTHORIZED: Final = 401
HTTP_STATUS_FORBIDDEN: Final = 403
HTTP_STATUS_NOT_FOUND: Final = 404
HTTP_STATUS_CONFLICT: Final = 409
HTTP_STATUS_TOO_MANY_REQUESTS: Final = 429
#: 参数类错误：请求本身有问题，换模型只会再错一次。
HTTP_STATUS_PARAMETER_ERRORS: Final = frozenset({400, 422})
#: 只剩文本的包装异常的兜底识别（小写子串）。
NO_FAILOVER_TEXT_MARKERS: Final = ("backend llm http 409:", "leakguard", "desktop_token_", "provider_auth_failed")
#: 上下文超长的明确文案（小写子串）。只收"上下文 / 输入长度超限"专属说法，不收 max_tokens、
#: 单字段超长等普通参数错误的说法；纯文本异常与"码被网关压成参数错误"两条兜底共用这一张表。
CONTEXT_OVERFLOW_TEXT_MARKERS: Final = (
    "context_tier_limit_exceeded",
    "context_length_exceeded",  # OpenAI / 兼容 OpenAI 的上游 error.code
    "maximum context length",  # OpenAI / DeepSeek：This model's maximum context length is N tokens
    "prompt is too long",  # Anthropic：prompt is too long: N tokens > M maximum
    "exceed context limit",  # Anthropic：input length and `max_tokens` exceed context limit
    "range of input length should be",  # 通义千问 / DashScope：Range of input length should be [1, N]
    "exceeded model token limit",  # Kimi / Moonshot：Your request exceeded model token limit: N
    "exceeds the maximum number of tokens allowed",  # Gemini：The input token count (N) exceeds ...
)
#: 网关把上游超长压成的"参数错误类"码（10-29 联调 J-5：上游 400 context_length_exceeded →
#: VALIDATION_ERROR）。码属于此集合、且 detail / upstream_error 带明确超长信号时按超长处理；
#: 网关改为下发 CONTEXT_OVERFLOW_CODES 后移除（见 docs/跨仓协作/上下文超长与鉴权错误码映射-联调.md）。
#: 后两项是 DAB 帧内无 code 时把上游 error.type 当 code 的形态（OpenAI / Anthropic 均为此 type）。
CONTEXT_OVERFLOW_MASKING_CODES: Final = frozenset({"VALIDATION_ERROR", "INVALID_REQUEST_ERROR", "BAD_REQUEST"})
#: 兜底识别的鉴权排除：本端或上游是 401 / 403 时，哪怕文案像超长也不改判（鉴权映射另案处理）。
CONTEXT_OVERFLOW_AUTH_STATUSES: Final = frozenset({401, 403})
#: sidecar 对前端统一的超长码：前端目录已登记、有专用文案与"新建对话"出口。
CONTEXT_OVERFLOW_WIRE_CODE: Final = "CONTEXT_TIER_LIMIT_EXCEEDED"
MODEL_UNAVAILABLE_TEXT_MARKERS: Final = ("model_not_found", "model_not_available", "model_not_callable")
RATE_LIMIT_TEXT_MARKERS: Final = ("provider_rate_limited", "quota_exhausted")
#: 模型服务额度用尽的文本兜底；必须先于 ``RATE_LIMIT_TEXT_MARKERS`` 比较（后者的 quota_exhausted 是它的子串）。
QUOTA_EXHAUSTED_TEXT_MARKERS: Final = ("provider_quota_exhausted",)
#: 拿到额度用尽的 model_key 在多长时间内不进随机兜底池（秒）。
QUOTA_EXHAUSTED_EXCLUDE_SECONDS: Final = 30 * 60.0
#: 额度用尽排除表最多记多少个 key（防止长时间运行无限增长；超出时丢最早到期的）。
QUOTA_EXCLUSION_MAX_ENTRIES: Final = 256

# ---------------------------------------------------------------------------
# 限流交接（带兜底切换的主请求遇 429 / 限流时不走长退避，见 rate_limit_handoff）
# ---------------------------------------------------------------------------
#: 上游给出的 Retry-After 不超过该秒数时原模型上等一次再发；更长（或没有）就直接切兜底。
#: 取 5s：低于常规退避首两档之和（2s+8s），用户在"重试中"提示下等得起；DAB 配额类
#: retry_after 动辄数十分钟，必须不等。
RATE_LIMIT_MAX_HONORED_RETRY_AFTER_SECONDS: Final = 5.0
#: 同一模型的一次调用内最多按 Retry-After 等几次；再被限流就交给切换 / 常规退避。
RATE_LIMIT_MAX_WAITS_PER_MODEL: Final = 1

#: 兜底切换失败后挂在原异常上的属性名：记录本次试过的兜底模型，供恢复卡如实上报。
FAILOVER_TRIED_ATTR: Final = "_stabledge_failover_tried"
#: 断网轮询超时后挂在原异常上的标记：网络问题不切换模型。
NETWORK_OFFLINE_ATTR: Final = "_stabledge_network_offline"

# ---------------------------------------------------------------------------
# 轮内粘滞（AgentState 字段名；invocation 每轮重置）
# ---------------------------------------------------------------------------
STATE_FAILOVER_MODEL: Final = "failover_model"
STATE_FAILOVER_TRIED_MODELS: Final = "failover_tried_models"
STATE_FAILOVER_RECHECK_AT: Final = "failover_recheck_at"
#: 粘滞期间每隔多久在下一次节点调用时先试一次主模型（秒）。回试失败要多费一次请求和两次 epoch 推进，
#: 取 5 分钟：瞬时故障多半已恢复，一轮 28 分钟也只多试五六次。
PRIMARY_RECHECK_INTERVAL_SECONDS: Final = 5 * 60.0
#: ``STATE_FAILOVER_RECHECK_AT`` 取此值表示本轮不再回试（主模型因上下文超长失败）。
PRIMARY_RECHECK_DISABLED: Final = -1.0

# ---------------------------------------------------------------------------
# 断网轮询
# ---------------------------------------------------------------------------
NETWORK_POLL_INTERVAL_SECONDS: Final = 5.0
NETWORK_WAIT_MAX_SECONDS: Final = 30 * 60.0
NETWORK_PROBE_TIMEOUT_SECONDS: Final = 3.0
HTTPS_DEFAULT_PORT: Final = 443
HTTP_DEFAULT_PORT: Final = 80
URL_SCHEME_HTTP: Final = "http"
