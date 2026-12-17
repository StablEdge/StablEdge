"""Cross-module shared constants.

This module is the **single source of truth** for cross-module literal
strings, default values, schema boundaries, logger namespaces, and other
values that would otherwise leak the same literal into multiple files.

Adding a new constant here is the documented path for any value that
satisfies *any* of the following:

- It is a route path or sub-segment;
- It is a logger namespace;
- It is a default value referenced from more than one module (Pydantic
  schema default, dataclass default, settings field default, etc.);
- It is a wire-shape token shared between an enum / Literal / settings
  alias and a runtime call site;
- It is a configuration default (provider base URL, inline catalog
  entry, etc.) shared between code and ``.env.example`` documentation.

Single-file literals (log format templates, validation error messages,
inline SQL, regex sources) are intentionally **not** moved here per the
"self-explanatory single-occurrence" exception.
"""

import httpx

# ---------------------------------------------------------------------------
# Route paths
# ---------------------------------------------------------------------------
# Full paths (with the ``/v1`` prefix that ``main.py`` adds via
# ``include_router(..., prefix="/v1")``); used by clients, docs, and tests.
CHAT_COMPLETIONS_PATH = "/v1/chat/completions"
IMAGE_GENERATIONS_PATH = "/v1/image/generations"
IMAGE_EDITS_PATH = "/v1/image/edits"
IMAGE_VISION_PATH = "/v1/image/vision"
IMAGE_STATUS_PATH = "/v1/image/status"
IMAGE_MODELS_PATH = "/v1/image/models"
ADMIN_HEALTH_PATH = "/v1/admin/health"
IMAGE_PROVIDER_MODELS_PATH = "/v1/image/provider-models"
IMAGE_MODEL_ENDPOINTS_PATH = "/v1/image/model-endpoints"
VIDEO_PROVIDER_MODELS_PATH = "/v1/video/provider-models"
VIDEO_MODEL_ENDPOINTS_PATH = "/v1/video/model-endpoints"
# Image capability API — read-only model capability views used by
# agents and integration callers. Three distinct surfaces are mounted
# under stable static prefixes so the FastAPI route matcher cannot
# treat the literal ``all`` as a model name (avoiding the classic
# static-vs-dynamic collision when both ``/all`` and ``/{model}``
# share the same parent path).
IMAGE_CAPABILITY_PATH = "/v1/image/capability"
IMAGE_CAPABILITY_ALL_PATH = "/v1/image/capability/all"
IMAGE_CAPABILITY_DETAIL_PATH = "/v1/image/capability/detail/{model}"

# LLM model config routes
LLM_MODELS_LIST_ROUTE = "/llm/models"
LLM_MODELS_UPSERT_ROUTE = "/llm/models"
LLM_MODELS_ITEM_ROUTE = "/llm/models/{model_id}"
LLM_MODELS_LIST_PATH = "/v1/llm/models"
LLM_MODELS_UPSERT_PATH = "/v1/llm/models"
LLM_MODELS_ITEM_PATH = "/v1/llm/models/{model_id}"

# ---------------------------------------------------------------------------
# LLM model_config — promoted runtime defaults (``temperature`` / ``max_tokens``)
# ---------------------------------------------------------------------------
# These values are the **single source of truth** for the LLM defaults
# promoted from ``model_config.default_params`` to dedicated columns by
# migration 018. Every layer that needs to read or validate them MUST
# import the constant here rather than re-spelling the literal:
#
# * ``app/api/schemas/request/llm_model_config.py`` — Pydantic ``Field``
#   defaults + ``ge``/``le`` bounds on the request schemas;
# * ``app/api/v1/_llm_default_params_promotion.py`` — legacy-payload
#   promotion guard (only promotes JSONB values that satisfy the same
#   bounds);
# * ``app/repo/impl/model_config_repository_impl.py`` — dataclass and
#   ORM defaults applied when a caller does not supply the value;
# * ``migrations/018_model_config_promote_temperature_max_tokens.sql``
#   — SQL ``DEFAULT`` clauses and back-fill range guard. (SQL cannot
#   import Python, so the migration repeats the literal under a header
#   comment that points back here.)
#
# Behaviour change note: ``LLM_DEFAULT_MAX_TOKENS`` deliberately
# overrides the legacy in-Python fallback of ``1024`` that the
# repository used to return when ``default_params.max_tokens`` was
# unset. Operators who relied on the lower cap must set a per-row
# override through ``PATCH /v1/llm/models/{model_id}``.
LLM_DEFAULT_TEMPERATURE: float = 0.7
LLM_DEFAULT_MAX_TOKENS: int = 64000
LLM_MIN_MAX_TOKENS: int = 4096
LLM_TEMPERATURE_MIN: float = 0.0
LLM_TEMPERATURE_MAX: float = 1.0
LLM_TEMPERATURE_STEP: float = 0.1

# Keys that used to live inside ``default_params`` but have been promoted
# to dedicated columns. The promotion helper strips these from any JSONB
# blob that still carries them (legacy SDK / pre-rollout admin UI), and
# the admin-backend proxy applies the same strip on the wire boundary
# so model-hub's persisted ``default_params`` stops being a parallel
# source of truth for these two parameters.
LLM_PROMOTED_DEFAULT_PARAM_KEYS: frozenset[str] = frozenset({"temperature", "max_tokens"})

# ---------------------------------------------------------------------------
# LLM streaming transport — connect/read split + downstream heartbeat (P0-B)
# ---------------------------------------------------------------------------
# Long-task streaming fix: upstream LLM calls split the httpx timeout into a
# small ``connect`` (fail fast when the gateway is unreachable) and a ``read``
# equal to ``timeout_ms`` (the silent-think budget — how long the upstream may
# stay byte-silent before/while producing tokens). Previously a single scalar
# timeout cut every silent-thinking turn at ~60s. These values are the single
# source of truth imported by every provider ``client_factory``.
MODEL_HUB_UPSTREAM_CONNECT_TIMEOUT_SECONDS: float = 5.0
# ``timeout_ms`` is the per-model upstream ``read`` (silent-think) budget. The
# default is generous because reasoning models stream nothing for long stretches
# while thinking; operators tune it per row. 900_000ms = 15min matches the
# desktop agent's long tool_use silence budget (Claude blocking tool calls).
# Existing DB rows are widened by migration 037 (one-time UPDATE).
LLM_DEFAULT_TIMEOUT_MS: int = 900_000
# Fallback applied (in seconds) when a row's ``timeout_ms`` is NULL.
LLM_DEFAULT_TIMEOUT_SECONDS_FALLBACK: int = 900
# During upstream silence model-hub injects a ``{"type": "ping"}`` SSE frame to
# DAB every interval. This keeps each downstream hop's read watchdog fed and the
# UI in a loading state. Must stay well below every downstream read watchdog
# threshold (DAB/sidecar use 60s) so heartbeats can never be mistaken for a hang.
MODEL_HUB_STREAM_HEARTBEAT_SECONDS: float = 15.0
# Wire ``type`` of the injected heartbeat frame. Matches Anthropic's native
# ``ping`` event and the ignore logic in DAB / sidecar / frontend — part of the
# cross-process SSE contract, so it lives in the single-source constants module.
STREAM_EVENT_TYPE_PING: str = "ping"
# Wire ``type`` of the structured error frame emitted when the upstream stream
# dies mid-flight (read timeout / transport drop). Matches Anthropic's native
# ``error`` event shape so DAB's existing SSE_EVENT_ERROR handling raises a
# classifiable StreamError instead of seeing a bare connection close.
STREAM_EVENT_TYPE_ERROR: str = "error"
# ``error.type`` value for upstream silent-read timeouts. Mirrors Anthropic's
# ``timeout_error`` so downstream retry guards can match a single marker for
# both upstream-originated and model-hub-originated timeout errors.
STREAM_ERROR_TYPE_TIMEOUT: str = "timeout_error"
# ``error.type`` value for non-timeout mid-stream transport failures
# (connection reset, protocol error). Retryable downstream, distinct marker.
STREAM_ERROR_TYPE_UPSTREAM_DISCONNECT: str = "upstream_disconnect"
# Fallback ``error.type`` for provider failures that do not expose a native
# Anthropic-compatible error type. Provider-native types are preserved when
# present so downstream callers receive the most specific classification.
STREAM_ERROR_TYPE_PROVIDER: str = "provider_error"
# Anthropic-shaped terminal event ``type``. Every provider bridge
# (anthropic passthrough, general_responses, general/unified completions,
# zai/qwen/moonshot and relay converters) emits this as the last business event;
# its absence at stream exhaustion means the upstream was truncated mid-flight.
STREAM_EVENT_TYPE_MESSAGE_STOP: str = "message_stop"
# Error message for streams that exhaust without ``message_stop``. Starts with
# the ``upstream_disconnect`` marker so DAB/sidecar retry guards classify it as
# a transient link truncation instead of a silent fake success (Claude giant
# tool_use truncation root cause — desktop "silent task end" bug).
STREAM_NO_TERMINAL_EVENT_MESSAGE: str = (
    "upstream_disconnect: provider stream exhausted without a terminal "
    "message_stop event (upstream truncated mid-flight)"
)
# Transparent retries model-hub performs when a unified ``/v1/messages`` stream
# is established but the upstream drops before a single event was forwarded
# downstream (prod ~0.1% ``RemoteProtocolError: incomplete chunked read``).
# Nothing observable has reached the caller yet, so reopening is invisible.
# The replay is additionally bounded by ``MAX_KEY_ATTEMPTS_PER_REQUEST`` (see
# below): every dispatch of the request (initial failover + replay, including
# reuse of the same key) counts, so a request whose first dispatch already used
# the whole budget is never replayed.
#
# These are only the *defaults* of the runtime settings
# ``MESSAGES_STREAM_PREFIRST_MAX_RETRIES`` / ``MESSAGES_STREAM_PREFIRST_BACKOFF_MS``
# / ``MESSAGES_STREAM_PREFIRST_BACKOFF_JITTER_RATIO`` (``app/config/settings.py``);
# the service reads the settings, never these constants directly. 11-24 prod:
# a relay dropped in bursts and one immediate retry recovered only ~71%, so the
# default retries twice and waits before each retry. The n-th retry waits
# ``BACKOFF_MS[n-1]`` (the last value once the list is exhausted), scaled by a
# uniform factor in ``[1 - JITTER_RATIO, 1 + JITTER_RATIO]``.
MESSAGES_STREAM_PREFIRST_DEFAULT_MAX_RETRIES: int = 2
MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_MS: tuple[int, ...] = (500, 1500)
MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_JITTER_RATIO: float = 0.2
# Validation bounds for the settings above. The retry count is further capped
# by ``MAX_KEY_ATTEMPTS_PER_REQUEST`` at runtime; one backoff wait is capped so
# a typo cannot park a stream for minutes before its first event.
MESSAGES_STREAM_PREFIRST_MAX_RETRIES_LIMIT: int = 5
MESSAGES_STREAM_PREFIRST_BACKOFF_MS_LIMIT: int = 10_000

# ---------------------------------------------------------------------------
# Per-request upstream attempt caps (retry amplification guard)
# ---------------------------------------------------------------------------
# One client request used to fan out through stacked retry layers: the
# service-level key failover loop (every key in the pool), the OpenAI / Ark
# SDK's own ``max_retries``, the ``/v1/messages`` pre-first-event stream
# replay and the Cloudflare 52x "retryable" classification (which only feeds
# the key loop). On upstream 429 / 52x storms the call count multiplied.
#
# ``MAX_KEY_ATTEMPTS_PER_REQUEST`` caps how many credentials one upstream model
# call may try (text paths: chat/completions, responses, messages; each MCP
# turn is one call). Pools smaller than the cap use their real size. On the
# ``/v1/messages`` stream path the cap is a *cumulative* attempt budget: the
# initial dispatch and the pre-first-event replay share it.
MAX_KEY_ATTEMPTS_PER_REQUEST: int = 3
# ``max_retries`` passed explicitly to the OpenAI (``AsyncOpenAI``) and Ark
# (``Ark``) SDK clients. Before this cap both relied on the SDK default, which
# is already 2 (openai 2.32.0 ``openai._constants.DEFAULT_MAX_RETRIES``;
# volcengine-python-sdk 5.0.27 ``volcenginesdkarkruntime._constants.
# DEFAULT_MAX_RETRIES``), so this pins the value instead of changing it. The
# SDKs retry 408 / 409 / 429 / >=500 (52x included) and connection errors.
#
# Worst-case upstream HTTP requests of one non-streaming ``/v1/messages`` call
# (K = credentials handed out for the model):
#   (min(K, MAX_KEY_ATTEMPTS_PER_REQUEST) + MAX_TOKENS_RETRIES_PER_CALL)
#   x requests per attempt
# * ``+ MAX_TOKENS_RETRIES_PER_CALL``: an upstream ``max_tokens`` rejection
#   re-queues the same key once per call (P-040b), on top of the key budget.
# * Requests per attempt: what the adapter on the call's path may send for one
#   key, declared on the adapter (``upstream_sends_per_attempt``, see
#   ``app.providers.llm.upstream_sends``): 1 + PROVIDER_SDK_MAX_RETRIES for an
#   SDK client with built-in retries, 2 for an adapter that resends once after
#   a thinking-signature rejection, 1 for a single direct request. An adapter
#   without a declaration has no computable bound.
# With the defaults: 4 (one request per attempt), 8 (thinking-signature
# resend) or 12 (SDK). ``app.services.upstream_attempt_limits.
# max_upstream_sends_per_call`` computes it; the Me core enforces it per call.
# The ``/v1/messages`` stream path shares the key budget with its
# pre-first-event replay (1 + ``MESSAGES_STREAM_PREFIRST_MAX_RETRIES``, never
# above ``MAX_KEY_ATTEMPTS_PER_REQUEST``); no bound is published for streams.
# Versus before the key cap: the SDK factor is unchanged (it was already the
# SDK default 2); for K > 3 the key loop no longer grows with the pool.
PROVIDER_SDK_MAX_RETRIES: int = 2
# Same-key resends after an upstream ``max_tokens`` rejection, per call (P-040b).
MAX_TOKENS_RETRIES_PER_CALL: int = 1
# Exceptions eligible for that retry. ``TransportError`` covers protocol drops,
# connection reset / refused and connect / pool timeouts (``TimeoutException``
# subclasses ``TransportError``).
MESSAGES_STREAM_PREFIRST_RETRYABLE_EXCEPTIONS: tuple[type[BaseException], ...] = (
    httpx.TransportError,
)
# Carved out of the retryable set: a read/write timeout means the upstream was
# silent for the whole ``timeout_ms`` budget (up to 15 min). Retrying would
# double the caller's wait; surface the ``timeout_error`` frame and let DAB decide.
MESSAGES_STREAM_PREFIRST_NON_RETRYABLE_EXCEPTIONS: tuple[type[BaseException], ...] = (
    httpx.ReadTimeout,
    httpx.WriteTimeout,
)
# Extra ``error`` fields on retryable ``upstream_disconnect`` / ``timeout_error``
# frames so DAB knows whether model-hub already retried internally.
# ``internal_retried`` is true only when the pre-first-event retry ran and the
# stream still failed; ``attempts`` counts upstream stream attempts (1 = none).
STREAM_ERROR_KEY_INTERNAL_RETRIED: str = "internal_retried"
STREAM_ERROR_KEY_ATTEMPTS: str = "attempts"

# ---------------------------------------------------------------------------
# Upstream quota / balance exhaustion (11-26 incident: HTTP 402 with a
# ``permission_error`` body was surfaced as a retryable auth failure)
# ---------------------------------------------------------------------------
# Defaults of the ``UPSTREAM_QUOTA_*`` settings (``app/config/settings.py``)
# read by ``app/providers/llm/upstream_quota_policy.py``. Generic vocabulary
# only -- no vendor names, no per-model rules.
#
# ``error.type`` / ``error.code`` values (case-insensitive) meaning "quota /
# balance / billing exhausted".
UPSTREAM_QUOTA_DEFAULT_ERROR_TYPES: tuple[str, ...] = (
    "billing_error",
    "insufficient_quota",
    "insufficient_balance",
    "quota_exceeded",
    "arrearage",
    "payment_required",
)
# Message keywords (case-insensitive). One entry is one rule; terms joined by
# ``UPSTREAM_QUOTA_KEYWORD_ALL_OF_SEPARATOR`` must all occur in the message
# (``quota&exhausted`` = both words present, in any order).
UPSTREAM_QUOTA_KEYWORD_ALL_OF_SEPARATOR: str = "&"
UPSTREAM_QUOTA_DEFAULT_MESSAGE_KEYWORDS: tuple[str, ...] = (
    "quota&exhausted",
    "insufficient balance",
    "insufficient_quota",
    "postpaid billing",
    "余额不足",
    "欠费",
    "额度已用尽",
)
# HTTP status that always means "quota exhausted" regardless of the body type.
UPSTREAM_QUOTA_HTTP_STATUS: int = 402
# Process-local cool-down (seconds) of a key that hit an exhausted quota; the
# selector moves it to the end of the candidate list (never drops it). ``0``
# disables the cool-down.
UPSTREAM_QUOTA_DEFAULT_KEY_COOLDOWN_SECONDS: float = 600.0

# ---------------------------------------------------------------------------
# Upstream "input exceeds the context window" (0.4.7 batch 4)
# ---------------------------------------------------------------------------
# Defaults of the ``UPSTREAM_CONTEXT_LENGTH_*`` settings read by
# ``app/providers/llm/context_length_policy.py``. Generic vocabulary only -- no
# vendor names, no per-model rules. A hit becomes the non-retryable
# ``CONTEXT_LENGTH_EXCEEDED`` (HTTP 400) before key failover runs.
#
# ``error.type`` / ``error.code`` values (case-insensitive, exact match).
UPSTREAM_CONTEXT_LENGTH_DEFAULT_ERROR_TYPES: tuple[str, ...] = (
    "context_length_exceeded",
    "1261",
)
# Message keywords (case-insensitive substrings; ``a&b`` needs every term).
# Kept in step with the desktop's ``CONTEXT_OVERFLOW_TEXT_MARKERS``. Loose
# phrases such as "max_tokens is too large", "maximum length" or a bare
# "token limit" are left out on purpose: they also describe output limits.
UPSTREAM_CONTEXT_LENGTH_DEFAULT_MESSAGE_KEYWORDS: tuple[str, ...] = (
    "context_length_exceeded",
    "context_tier_limit_exceeded",
    "maximum context length",
    "prompt is too long",
    "exceed context limit",
    "range of input length should be",
    "exceeded model token limit",
    "exceeds the maximum number of tokens allowed",
    "input token length too long",
    "exceed max message tokens",
    "prompt exceeds max length",
    "prompt 超长",
)
# Upstream HTTP statuses the rules apply to; an in-stream error has no status
# and always qualifies. 401 / 403 (auth) and 413 (request bytes too large) are
# never a context overflow.
UPSTREAM_CONTEXT_LENGTH_HTTP_STATUSES: frozenset[int] = frozenset({400, 422})
# Gateway answer of a recognised overflow.
CONTEXT_LENGTH_EXCEEDED_HTTP_STATUS: int = 400
# ``upstream_error`` diagnostic keys of ``CONTEXT_LENGTH_EXCEEDED`` (names
# agreed with the desktop and DAB; a value that is not known is left out).
CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE: str = "original_error_code"
CONTEXT_LENGTH_KEY_CONTEXT_WINDOW_TOKENS: str = "context_window_tokens"
CONTEXT_LENGTH_KEY_ESTIMATED_TOKENS: str = "estimated_tokens"
CONTEXT_LENGTH_KEY_MODEL: str = "model"
# The window the upstream itself stated in the overflow answer. Also
# fills ``context_window_tokens`` when the model has no configured window.
CONTEXT_LENGTH_KEY_UPSTREAM_CONTEXT_WINDOW_TOKENS: str = "upstream_context_window_tokens"
# How a stated window is found in a recognised overflow, generic data only:
# error-object keys holding the window as an integer, then message patterns
# with exactly one capture group (the window; digits, commas allowed). A
# pattern must name the limit, never the request's own size. Matched
# case-insensitively; values outside the range are ignored.
UPSTREAM_CONTEXT_WINDOW_ERROR_KEYS: tuple[str, ...] = ("n_ctx", "context_window")
UPSTREAM_CONTEXT_WINDOW_MESSAGE_PATTERNS: tuple[str, ...] = (
    r"maximum context length is ([\d,]+)",
    r"tokens? > ([\d,]+) maximum",
    r"range of input length should be \[\s*\d+\s*,\s*([\d,]+)\s*\]",
    r"exceeded model token limit\s*:?\s*([\d,]+)",
    r"exceeds the maximum number of tokens allowed \(([\d,]+)\)",
    r"available context size \(([\d,]+) tokens?\)",
)
UPSTREAM_CONTEXT_WINDOW_RANGE: tuple[int, int] = (1024, 10_000_000)
# Allowed shape of ``original_error_code`` (anything else is dropped).
CONTEXT_LENGTH_ORIGINAL_ERROR_CODE_PATTERN: str = r"^[A-Za-z0-9._:-]{1,128}$"

# ---------------------------------------------------------------------------
# LLM model_config — per-model billing strategy (migration 019)
# ---------------------------------------------------------------------------
# ``tokens_multiplier`` and ``tokens_price_adjustment_percent`` are
# dedicated columns on ``model_config`` that capture the sell-side
# billing strategy per LLM model. They participate in the final price
# computed by :class:`app.services.text_pricing_calculator.TextPricingCalculator`
# as:
#
#     billable_amount = used_tokens
#                     × tokens_multiplier
#                     × unit_price
#                     × (1 + tokens_price_adjustment_percent / 100)
#
# The defaults are the "identity" values that preserve existing billing
# behaviour (multiplier 1.0, adjustment 0%); operators opt into a
# strategy by editing the row through the admin UI. Range guards match
# the SQL ``CHECK`` constraints in migration 019.
LLM_DEFAULT_TOKENS_MULTIPLIER: float = 1.0
LLM_DEFAULT_TOKENS_PRICE_ADJUSTMENT_PERCENT: float = 0.0
LLM_TOKENS_MULTIPLIER_MIN: float = 0.0
LLM_TOKENS_MULTIPLIER_MAX: float = 1000.0
# step suited to "按 0.01 倍" 调档 (smallest visible unit) — surfaced
# to the admin number input so operators do not see 0.6999999... in UI.
LLM_TOKENS_MULTIPLIER_STEP: float = 0.01
# -100 = 全免；+1000 = 涨 10 倍封顶。再大没有运营意义，DB CHECK 同步。
LLM_TOKENS_PRICE_ADJUSTMENT_PERCENT_MIN: float = -100.0
LLM_TOKENS_PRICE_ADJUSTMENT_PERCENT_MAX: float = 1000.0
LLM_TOKENS_PRICE_ADJUSTMENT_PERCENT_STEP: float = 0.01

# ``model_config.cost_token_pricing`` (内部成本价 JSONB) 的强约束白名单。
#
# 历史上 schema validator 只校验 `prices.*` 子树，对 `currency` / `unit`
# 完全开放，导致：
#   1. admin UI 在保存时把 JSONB 里的 `currency` 字段抹掉（前端 encode
#      只输出 `prices`）；
#   2. 现在没有任何消费方读 `cost_token_pricing.currency`，所谓"上游成本
#      是 USD 还是 CNY"事实上是无定义的；
#   3. 业务上上游成本币和我们对用户的 `pricing.currency` 经常不一致
#      （anthropic / openai 按 USD 结成本，我们对用户售价是 CNY）。
#
# Migration 020 + schema 强校验把 `currency` 重新提升为必填，按 provider
# 推断历史行（anthropic / openai → USD，其余 → CNY），白名单留扩展位。
# 暂时只接受 CNY / USD；以后想加 EUR 等只动这两个常量。
LLM_COST_PRICING_CURRENCY_WHITELIST: frozenset[str] = frozenset({"CNY", "USD"})
LLM_COST_PRICING_UNIT_WHITELIST: frozenset[str] = frozenset({"per_million_tokens"})
# 默认值仅用于:
#   * UI 新建模型时表单初值
#   * migration 020 兜底回填 ("除了 anthropic / openai 之外的 provider")
# Schema 校验始终要求 currency / unit 显式存在；这两个常量不作为
# "缺省即自动填" 的语义来源——admin UI 必须显式提交。
LLM_COST_PRICING_DEFAULT_CURRENCY: str = "CNY"
LLM_COST_PRICING_DEFAULT_UNIT: str = "per_million_tokens"
# 按 provider 推断 cost currency 的查找表，migration 020 + adminfront
# 新建模型时使用。键统一小写。明确登记的 provider 都是按 USD 结成本的
# 海外供应商；未登记的回落到 ``LLM_COST_PRICING_DEFAULT_CURRENCY``。
LLM_COST_PRICING_USD_PROVIDERS: frozenset[str] = frozenset({"anthropic", "openai"})

# LLM public model catalog (anonymous read API). The public listing
# returns the operator-curated catalog (``model_catalog``
# rows with ``domain='llm'``) joined to ``model_config`` capability +
# ``pricing`` summary fields, with internal-only columns
# (``cost_token_pricing``, ``extra_config``, ``pricing_uuid``) stripped
# so it can be served without ``MODEL_HUB_ADMIN_TOKEN``.
LLM_PUBLIC_MODELS_ROUTE = "/llm/public-models"
LLM_PUBLIC_MODELS_PATH = "/v1/llm/public-models"

# LLM model price list (anonymous read API). A price-focused, slimmer
# projection of the same public catalog for open-source deployments
# that pick models via API. Always served as the anonymous principal,
# so dedicated (api_pool-bound) models never appear.
LLM_MODEL_PRICES_ROUTE = "/llm/model-prices"
LLM_MODEL_PRICES_PATH = "/v1/llm/model-prices"

# Provider runtime catalogue discovery API (anonymous read, admin write
# only via ``provider_api_keys`` writes — the catalogue itself is code,
# not DB data). The route lives under ``/llm/`` rather than ``/admin/``
# because anonymous frontends consume the active-only projection to
# render runtime selectors; admin token only unlocks the
# ``include_inactive=true`` query expansion. See
# ``app/api/v1/provider_runtimes.py`` for handler details.
LLM_PROVIDER_RUNTIMES_ROUTE = "/llm/provider-runtimes"
LLM_PROVIDER_RUNTIMES_PATH = "/v1/llm/provider-runtimes"

# Router-level path segments (without the ``/v1`` prefix); used by the
# FastAPI router decorators in ``app/api/v1/*``.
IMAGE_GENERATIONS_ROUTE = "/image/generations"
IMAGE_EDITS_ROUTE = "/image/edits"
IMAGE_VISION_ROUTE = "/image/vision"
IMAGE_STATUS_ROUTE = "/image/status"
IMAGE_MODELS_ROUTE = "/image/models"
ADMIN_HEALTH_ROUTE = "/admin/health"
IMAGE_PROVIDER_MODELS_ROUTE = "/image/provider-models"
IMAGE_MODEL_ENDPOINTS_ROUTE = "/image/model-endpoints"
VIDEO_PROVIDER_MODELS_ROUTE = "/video/provider-models"
VIDEO_MODEL_ENDPOINTS_ROUTE = "/video/model-endpoints"
VIDEO_CAPABILITY_ROUTE = "/video/capability"
VIDEO_CAPABILITY_ALL_ROUTE = "/video/capability/all"
VIDEO_CAPABILITY_DETAIL_ROUTE = "/video/capability/detail/{model}"
IMAGE_CAPABILITY_ROUTE = "/image/capability"
IMAGE_CAPABILITY_ALL_ROUTE = "/image/capability/all"
IMAGE_CAPABILITY_DETAIL_ROUTE = "/image/capability/detail/{model}"
HEALTH_ROUTE = "/health"
HEALTH_PATH = "/v1/health"

# Explicit (PATH, ROUTE) pairs consumed by
# ``tests/unit/test_route_constants_consistency.py`` to defend against
# silent drift between the two declarations. New image routes must be
# appended here in addition to the constants above.
IMAGE_ROUTE_PATH_PAIRS: tuple[tuple[str, str], ...] = (
    (IMAGE_GENERATIONS_PATH, IMAGE_GENERATIONS_ROUTE),
    (IMAGE_EDITS_PATH, IMAGE_EDITS_ROUTE),
    (IMAGE_VISION_PATH, IMAGE_VISION_ROUTE),
    (IMAGE_STATUS_PATH, IMAGE_STATUS_ROUTE),
    (IMAGE_MODELS_PATH, IMAGE_MODELS_ROUTE),
    (IMAGE_CAPABILITY_PATH, IMAGE_CAPABILITY_ROUTE),
    (IMAGE_CAPABILITY_ALL_PATH, IMAGE_CAPABILITY_ALL_ROUTE),
    (IMAGE_CAPABILITY_DETAIL_PATH, IMAGE_CAPABILITY_DETAIL_ROUTE),
)

# Fixed message returned by every ``CAPABILITY_NOT_IMPLEMENTED`` stub.
# Centralised so callers and tests assert against a single source of
# truth, and so the message never drifts into "provider not supported"
# wording (which would mislead callers into changing models or keys).
CAPABILITY_NOT_IMPLEMENTED_MESSAGE = (
    "route reserved; capability is not implemented in model-hub yet"
)

# ---------------------------------------------------------------------------
# Provider endpoint identifiers
# ---------------------------------------------------------------------------
# These string tokens are **also** declared in the
# ``ProviderEndpoint`` Literal in
# ``app/services/provider_endpoint_url_resolver.py`` because Python's
# ``Literal[...]`` syntax requires literal arguments. The Literal is the
# *type-level* declaration; the constants below are the *value-level*
# reference used by call sites (e.g. ``credential_for_endpoint(cred,
# ENDPOINT_IMAGE_GENERATION)``). Keep both sides in sync.
#
# ``ENDPOINT_IMAGE_EDIT`` is the P2 P2-2 addition: edits can now resolve
# their own ``base_url`` (via ``ProviderCredential.endpoint_base_urls``
# or ``extra_config.base_urls``). Adapters that share the generation
# URL stay safe because :func:`resolve_base_url` falls back to the
# credential's default ``base_url`` whenever an endpoint-specific
# override is absent.
ENDPOINT_CHAT_COMPLETIONS = "chat_completions"
ENDPOINT_RESPONSES = "responses"
ENDPOINT_FILES = "files"
ENDPOINT_IMAGE_GENERATION = "image_generation"
ENDPOINT_IMAGE_EDIT = "image_edit"
ENDPOINT_VIDEO_GENERATION = "video_generation"

# ---------------------------------------------------------------------------
# Model-hub admin defaults
# ---------------------------------------------------------------------------
DEFAULT_MULTIMEDIA_DOMAIN = "image"
DEFAULT_MULTIMEDIA_AUTH_KIND = "bearer"
DEFAULT_MULTIMEDIA_PRIORITY = 100
DEFAULT_MULTIMEDIA_WEIGHT = 1
DEFAULT_MULTIMEDIA_STATUS = "active"
DEFAULT_MULTIMEDIA_CIRCUIT_STATE = "closed"
ADMIN_API_SHELL_MESSAGE = "Admin API shell is available."
HEALTH_STATUS_OK = "ok"
MODEL_HUB_SERVICE_NAME = "model-hub"
SECRET_MASK_SEPARATOR = "***"

# Fixed user-facing message returned by ``GET /v1/image/status``. Kept
# stable across releases so external uptime monitors and admin dashboards
# can reverse-drift assert against the literal. The wording must not
# leak implementation details (P-phase ids, Redis, SQL) and must not
# describe routes/endpoints (those belong in ``/v1/image/provider-models``
# and ``/v1/image/models``), so the message stays
# stable for users.
IMAGE_DOMAIN_HEALTH_MESSAGE = (
    "Image domain registry is loaded; this endpoint reports YAML/registry "
    "health only and does not call any provider."
)
VIDEO_DOMAIN_HEALTH_MESSAGE = "video domain registry loaded"

# ---------------------------------------------------------------------------
# Image domain - schema boundaries
# ---------------------------------------------------------------------------
# Pydantic ``Field(...)`` constraints for ``ImageGenerationRequest``.
IMAGE_PROMPT_MIN_LENGTH = 1
IMAGE_PROMPT_MAX_LENGTH = 4000
IMAGE_N_MIN = 1
IMAGE_N_MAX = 10

# ---------------------------------------------------------------------------
# Image domain - mode field (provider-specific capability switch)
# ---------------------------------------------------------------------------
# The unified ``ImageGenerationRequest.mode`` selects a provider/model
# specific image generation/edit behaviour without breaking the OpenAI
# Images shape. ``none`` is the documented "no special mode" sentinel:
# providers must not parse it, map it, or forward it upstream. Providers
# whose YAML declares ``constraints.mode_required=true`` (Volcengine
# Seedream as of this round) must reject ``mode=none`` with a
# ``VALIDATION_ERROR``.
IMAGE_MODE_NONE = "none"
IMAGE_MODE_TEXT_TO_IMAGE = "text_to_image"
IMAGE_MODE_TEXT_TO_IMAGES = "text_to_images"
IMAGE_MODE_IMAGE_TO_IMAGE = "image_to_image"
IMAGE_MODE_IMAGES_TO_IMAGE = "images_to_image"
IMAGE_MODE_IMAGE_TO_IMAGES = "image_to_images"
IMAGE_MODE_IMAGES_TO_IMAGES = "images_to_images"

# Cross-module endpoint groupings consumed by the unified API contract.
# ``GENERATION_ALLOWED`` / ``EDIT_ALLOWED`` mirror the route-level mode
# whitelists of the generation and edit endpoints; ``SINGLE_OUTPUT`` / ``GROUP_OUTPUT``
# describe the ``n`` semantics enforced uniformly across providers
# (single-output modes require ``n=1``; group-output modes require
# ``n>=2``). The Volcengine provider re-exports these via its
# ``volcengine_constants.py`` aliases so the strings only live in one
# place. Provider-specific groupings (e.g. Volcengine's
# single-reference vs. multi-reference axis) stay inside their own
# module because they are not cross-provider concepts.
IMAGE_MODE_GENERATION_ALLOWED: tuple[str, ...] = (
    IMAGE_MODE_TEXT_TO_IMAGE,
    IMAGE_MODE_TEXT_TO_IMAGES,
)
IMAGE_MODE_EDIT_ALLOWED: tuple[str, ...] = (
    IMAGE_MODE_IMAGE_TO_IMAGE,
    IMAGE_MODE_IMAGES_TO_IMAGE,
    IMAGE_MODE_IMAGE_TO_IMAGES,
    IMAGE_MODE_IMAGES_TO_IMAGES,
)
IMAGE_MODE_SINGLE_OUTPUT: tuple[str, ...] = (
    IMAGE_MODE_TEXT_TO_IMAGE,
    IMAGE_MODE_IMAGE_TO_IMAGE,
    IMAGE_MODE_IMAGES_TO_IMAGE,
)
IMAGE_MODE_GROUP_OUTPUT: tuple[str, ...] = (
    IMAGE_MODE_TEXT_TO_IMAGES,
    IMAGE_MODE_IMAGE_TO_IMAGES,
    IMAGE_MODE_IMAGES_TO_IMAGES,
)

# YAML ``constraints`` keys for ``mode_values`` discoverability and
# ``mode_required`` enforcement. Centralised here so the YAML loader,
# the registry projection, and the API response schema all import the
# same literal.
IMAGE_CONSTRAINT_MODE_VALUES_KEY = "mode_values"
IMAGE_CONSTRAINT_MODE_REQUIRED_KEY = "mode_required"
IMAGE_CONSTRAINT_BACKGROUND_VALUES_KEY = "background_values"
IMAGE_CONSTRAINT_OUTPUT_FORMAT_VALUES_KEY = "output_format_values"

# Default mode emitted by API/domain/command layers when the caller
# omits ``mode``. Providers that do not declare ``mode_required=true``
# must keep treating ``mode=none`` as "no special mode" and ignore the
# field; providers that require an explicit mode (Volcengine Seedream
# via ``constraints.mode_required=true``) have ``mode=none`` rejected
# by ``ImageGenerationApplicationService._validate_request_mode``
# before any adapter is dispatched.
DEFAULT_IMAGE_MODE = IMAGE_MODE_NONE


# ---------------------------------------------------------------------------
# Image domain - default values
# ---------------------------------------------------------------------------
# These defaults are referenced from at least three modules:
#   * ``app/api/schemas/request/image.py`` (Pydantic Field defaults)
#   * ``app/domain/models/image_generation_request.py`` (dataclass defaults)
#   * ``app/application/commands/image_generation_create_command.py``
#     (command dataclass defaults)
# Centralizing here keeps the three layers from drifting silently.
DEFAULT_IMAGE_ASPECT_RATIO = "auto"
DEFAULT_IMAGE_SIZE = ""
# Quality is the OpenAI Images-style tier with a hub-side ``none`` escape
# value: ``none / low / medium / high``. Pixel resolution intent (e.g.
# 1080p / 2K / 4K) belongs in ``size``. The ``none`` value is the
# "unified-interface escape": adapters look up the model yaml's
# ``default_params.quality`` to decide whether to forward the field
# upstream.
# Hub default ``medium`` keeps OpenAI-derived models at a sensible
# cost/quality midpoint without callers having to set the field.
DEFAULT_IMAGE_QUALITY = "medium"
DEFAULT_IMAGE_N = 1
DEFAULT_IMAGE_RESPONSE_FORMAT = "url"
DEFAULT_IMAGE_NORMALIZE_TO_OSS = False

# Default per-call image provider timeout (seconds). Used when SQL
# ``multimedia_models.extra_config.timeout_seconds`` is unset and as the
# Settings field default of every ``*image_request_timeout_seconds``
# knob. Precedence: SQL ``extra_config.timeout_seconds`` -> settings ->
# this value. 0.4.5: raised 300 -> 900 for every image provider alike.
# Large-size / high-quality generations regularly run past 300 seconds,
# and an upstream that already accepted the request keeps generating
# (and billing) after a client-side timeout, so a short timeout only
# turns a slow success into a billed failure. The value is applied both
# as the httpx per-phase timeout and as the hard per-attempt wall-clock
# budget (``app.providers.image.image_call_timeout``). It must stay
# below ``IMAGE_JOB_DEFAULT_PROVIDER_TIMEOUT_SECONDS`` so the provider
# call -- not the worker's outer ``wait_for`` -- is what times out.
DEFAULT_IMAGE_TIMEOUT_SECONDS = 900

# ---------------------------------------------------------------------------
# Image domain - YAML constraint keys
# ---------------------------------------------------------------------------
# Wire-shape tokens shared between provider YAML files and runtime
# readers. Runtime readers
# (``ImageModelCapabilitySummary.from_constraints``,
# ``app/api/dependencies.py`` quality-levels resolver, etc.) project
# these values into request/response schemas. Adding a new key here is
# the documented path before introducing a new YAML field, so the YAML
# spec, projector and adapter wiring never read a literal string the
# spec did not declare.
IMAGE_SIZE_CONSTRAINT_PRESET_SIZES_BY_TIER_KEY = "preset_sizes_by_tier"
IMAGE_CONSTRAINT_QUALITY_LEVELS_KEY = "quality_levels"

# ---------------------------------------------------------------------------
# Image domain - response format tokens
# ---------------------------------------------------------------------------
IMAGE_RESPONSE_FORMAT_URL = "url"
IMAGE_RESPONSE_FORMAT_B64_JSON = "b64_json"

# ---------------------------------------------------------------------------
# Image domain - mock adapter
# ---------------------------------------------------------------------------
# Placeholder image source served by the dev-only mock adapter; the URL
# host is a public placeholder service that ignores side effects on the
# server side.
MOCK_IMAGE_PLACEHOLDER_URL = "https://placehold.co/1024x1024.png"
# Maximum prompt characters embedded into the placeholder URL query
# string, to keep the URL within reasonable length.
MOCK_IMAGE_PROMPT_PREVIEW_LENGTH = 80
# Fallback query value used when the prompt is empty.
MOCK_IMAGE_PROMPT_FALLBACK = "image"

# ---------------------------------------------------------------------------
# Image domain - API key id pattern
# ---------------------------------------------------------------------------
# Format string used by ``EnvBackedImageApiKeySelector`` when expanding a
# comma-separated key list into ``ProviderCredential.key_id`` values.
# Indices start at 0 (lower priority means higher preference).
IMAGE_API_KEY_ID_PATTERN = "{provider}-image-{index}"

# ---------------------------------------------------------------------------
# Image domain - logger namespaces
# ---------------------------------------------------------------------------
# Logger names form an observable contract: ELK / Loki dashboards filter
# on these strings, so they must not drift across the codebase.
IMAGE_GENERATION_LOGGER = "model_hub.image_generation"
IMAGE_USAGE_BILLING_LOGGER = "model_hub.image_usage_billing"
IMAGE_DOMAIN_STARTUP_LOGGER = "model_hub.image_domain.startup"

# ---------------------------------------------------------------------------
# Public capability surface (read APIs)
# ---------------------------------------------------------------------------
# Single source of truth for the literal values consumed by the
# capability projection layer (``app/api/v1/image_capability.py`` and
# the pricing summary helper used by ``/v1/image/models``). The values
# repeat ``DEFAULT_MULTIMEDIA_DOMAIN`` / ``DEFAULT_MULTIMEDIA_STATUS``
# semantically but are exposed under capability-scoped names so the
# capability code never reads the multimedia admin defaults directly.
PUBLIC_IMAGE_DOMAIN = DEFAULT_MULTIMEDIA_DOMAIN
PUBLIC_LLM_DOMAIN = "llm"
PUBLIC_CATALOG_STATUS_ACTIVE = DEFAULT_MULTIMEDIA_STATUS
# Visibility value the public catalog read surface treats as user-
# facing. The enum lives in
# :mod:`app.domain.enums.model_catalog_visibility_enum` but the
# constants module is the canonical place public-surface defaults
# live so the router never embeds a bare ``"public"`` literal.
PUBLIC_CATALOG_VISIBILITY = "public"

# ---------------------------------------------------------------------------
# Image domain - provider defaults
# ---------------------------------------------------------------------------
# Volcengine Ark public Beijing endpoint; mirrored to the Settings field
# default ``volcengine_image_base_url`` and to ``.env.example``.
VOLCENGINE_IMAGE_DEFAULT_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3"

# ---------------------------------------------------------------------------
# Image async task API (long-running generations / edits)
# ---------------------------------------------------------------------------
# Long-running image generation / edit tasks (up to 900s for some
# providers) cannot be served synchronously without holding HTTP
# connections open beyond reasonable load-balancer and CDN limits.
# The async surface accepts a submission and returns ``202 Accepted`` +
# a ``task_id`` (the public identifier the caller uses to poll / cancel
# the task). Externally the resource is named ``task``; internally the
# implementation (``image_generation_job`` table, Redis stream fields,
# DTO ``job_id`` fields, ``ImageJob*`` types) keeps the ``job`` naming
# to avoid an invasive rename of stable PG / Redis schemas. The
# projection layer (``app/api/v1/_image_job_projection.py``) is the
# single place where ``job_id`` flips to ``task_id`` on the wire.
#
# The async submission paths intentionally REUSE the same
# ``/v1/image/generations`` and ``/v1/image/edits`` URLs that the now-
# removed synchronous handlers used to occupy. Callers that submitted
# to those URLs previously now receive ``202 + task_id`` instead of an
# inline ``200 ImageGenerationResponse``; there is no ``/jobs`` legacy
# alias.
IMAGE_TASK_DETAIL_ROUTE = "/image/tasks/{task_id}"
IMAGE_TASK_CANCEL_ROUTE = "/image/tasks/{task_id}/cancel"
IMAGE_TASK_DETAIL_PATH = "/v1/image/tasks/{task_id}"
IMAGE_TASK_CANCEL_PATH = "/v1/image/tasks/{task_id}/cancel"

# Explicit (PATH, ROUTE) pairs for the task-semantic detail / cancel
# endpoints; ``(IMAGE_GENERATIONS_PATH, IMAGE_GENERATIONS_ROUTE)`` and
# ``(IMAGE_EDITS_PATH, IMAGE_EDITS_ROUTE)`` already live in
# ``IMAGE_ROUTE_PATH_PAIRS`` because those URLs now serve the async
# submission endpoints.
IMAGE_TASK_ROUTE_PATH_PAIRS: tuple[tuple[str, str], ...] = (
    (IMAGE_TASK_DETAIL_PATH, IMAGE_TASK_DETAIL_ROUTE),
    (IMAGE_TASK_CANCEL_PATH, IMAGE_TASK_CANCEL_ROUTE),
)

# Optional request header that lets callers safely retry a submission
# without creating duplicate jobs. Scoped by ``(caller_service, key)``
# so two different upstream services may legitimately reuse the same
# raw key without colliding. ``None`` (header absent) disables the
# idempotency check for that submission.
IMAGE_JOB_IDEMPOTENCY_HEADER = "Idempotency-Key"
IMAGE_JOB_IDEMPOTENCY_KEY_MAX_LENGTH = 200

# Logger namespaces for the async job surface. Kept separate from
# ``IMAGE_GENERATION_LOGGER`` so log routing / alerting can target
# the queue / worker subsystem independently of synchronous calls.
IMAGE_JOB_LOGGER = "model_hub.image_jobs"
IMAGE_JOB_WORKER_LOGGER = "model_hub.image_jobs.worker"
IMAGE_JOB_QUEUE_LOGGER = "model_hub.image_jobs.queue"

# Redis key fragments. The full key shape is
# ``{namespace}:{purpose}[:{scope}]``; centralising the fragments
# guards against typo drift between submit / worker / status code
# paths. The stream / consumer group names also have ``Settings``-
# backed overrides for environments that need to namespace by tenant.
IMAGE_JOB_REDIS_NAMESPACE = "model_hub:image_jobs"
IMAGE_JOB_REDIS_STREAM_DEFAULT = f"{IMAGE_JOB_REDIS_NAMESPACE}:stream"
IMAGE_JOB_REDIS_CONSUMER_GROUP_DEFAULT = "image-workers"
IMAGE_JOB_REDIS_LOCK_PREFIX = f"{IMAGE_JOB_REDIS_NAMESPACE}:lock"
IMAGE_JOB_REDIS_STATUS_PREFIX = f"{IMAGE_JOB_REDIS_NAMESPACE}:status"
IMAGE_JOB_REDIS_CANCEL_PREFIX = f"{IMAGE_JOB_REDIS_NAMESPACE}:cancel"
IMAGE_JOB_REDIS_IDEMPOTENCY_PREFIX = f"{IMAGE_JOB_REDIS_NAMESPACE}:idempotency"

# Stream envelope keys. Workers pull the job id only; the canonical
# payload is fetched from PG so the queue stays small and the source
# of truth stays single.
IMAGE_JOB_STREAM_FIELD_JOB_ID = "job_id"
IMAGE_JOB_STREAM_FIELD_TRACE_ID = "trace_id"
IMAGE_JOB_STREAM_FIELD_ENQUEUED_AT_MS = "enqueued_at_ms"

# Cancel flag sentinel value.
IMAGE_JOB_CANCEL_FLAG_VALUE = "1"

# Hot status keys. The hot status hash mirrors the PG row's user-facing
# subset so polling reads do not hit PG every time. PG remains
# authoritative on miss / TTL expiry.
IMAGE_JOB_HOT_STATUS_FIELD_STATUS = "status"
IMAGE_JOB_HOT_STATUS_FIELD_UPDATED_AT_MS = "updated_at_ms"
IMAGE_JOB_HOT_STATUS_FIELD_ERROR_CODE = "error_code"
IMAGE_JOB_HOT_STATUS_FIELD_ATTEMPT_NO = "attempt_no"

# Default TTLs (seconds). Must comfortably exceed the provider
# timeout. The lock TTL is the longest because a worker may still be
# inside the provider call while it owns the lock; the hot status TTL
# governs how long a finished job stays readable from Redis before
# the API has to read from PG.
# 0.4.5: worker outer provider timeout raised 900 -> 1020 so it stays
# above the 900s per-call image timeout (``DEFAULT_IMAGE_TIMEOUT_SECONDS``)
# plus reference download / storage headroom, and below the 1200s lock
# TTL / reclaim idle window. Ordering is checked at worker start-up
# (``app.workers.image_job_timeout_budget``).
IMAGE_JOB_DEFAULT_PROVIDER_TIMEOUT_SECONDS = 1020
IMAGE_JOB_DEFAULT_LOCK_TTL_SECONDS = 1200
IMAGE_JOB_DEFAULT_HOT_STATUS_TTL_SECONDS = 86_400
IMAGE_JOB_DEFAULT_CANCEL_TTL_SECONDS = 86_400
IMAGE_JOB_DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86_400
IMAGE_JOB_DEFAULT_WORKER_CONCURRENCY = 1
IMAGE_JOB_DEFAULT_MAX_ATTEMPTS = 1
IMAGE_JOB_DEFAULT_POLL_BLOCK_MS = 5_000
IMAGE_JOB_DEFAULT_RECLAIM_MIN_IDLE_MS = 1_200_000  # 20 minutes
IMAGE_JOB_DEFAULT_RECLAIM_BATCH = 16

# 0.4.5 generic size routing (configuration-only). Rules live solely in
# SQL ``multimedia_models.extra_config.size_routes`` of the *source*
# model; no rule means no routing. The global switch
# ``IMAGE_SIZE_ROUTING_ENABLED`` defaults to on.
IMAGE_SIZE_ROUTING_DEFAULT_ENABLED = True
IMAGE_SIZE_ROUTES_EXTRA_CONFIG_KEY = "size_routes"
IMAGE_SIZE_ROUTE_REASON_MIN_PIXELS = "size_min_pixels"
IMAGE_JOB_EXTRA_ROUTED_FROM_MODEL_ID = "routed_from_model_id"
IMAGE_JOB_EXTRA_ROUTE_REASON = "route_reason"
# Target-model ``constraints`` keys consulted by the size router. A
# request feature the target does not explicitly declare blocks routing.
IMAGE_CONSTRAINT_MAX_N_KEY = "max_n"
IMAGE_CONSTRAINT_SUPPORTS_MASK_KEY = "supports_mask"
IMAGE_CONSTRAINT_SUPPORTS_MULTI_IMAGE_EDIT_KEY = "supports_multi_image_edit"
IMAGE_CONSTRAINT_MAX_REFERENCE_IMAGES_KEY = "max_reference_images"
# Request ``extra`` top-level keys a model accepts. Absent / empty means
# "no extra accepted": any non-empty request ``extra`` blocks routing.
IMAGE_CONSTRAINT_SUPPORTED_EXTRA_KEYS_KEY = "supported_extra_keys"
# Canonical request ``extra`` key carrying an edit mask URL.
IMAGE_EXTRA_MASK_URL_KEY = "mask_url"

# PG status column allowed values. Mirrors the
# ``image_generation_job_status`` enum on the migration so the
# domain enum cannot drift from the DB CHECK constraint.
IMAGE_JOB_STATUS_QUEUED = "queued"
IMAGE_JOB_STATUS_RUNNING = "running"
IMAGE_JOB_STATUS_SUCCEEDED = "succeeded"
IMAGE_JOB_STATUS_FAILED = "failed"
IMAGE_JOB_STATUS_CANCELED = "canceled"

# PG kind column allowed values.
IMAGE_JOB_KIND_GENERATION = "image_generation"
IMAGE_JOB_KIND_EDIT = "image_edit"

# Job submission default kept tiny so smoke tests can boot without a
# provider key; workers refuse to start a job whose attempt counter
# already matches max_attempts.
IMAGE_JOB_TABLE_NAME = "image_generation_job"

# Video async task API. Video is implemented as a separate capability domain
# rather than being folded into the image async job table because provider
# polling, artifacts, and pricing metrics differ from image generation.
VIDEO_GENERATIONS_ROUTE = "/video/generations"
VIDEO_STATUS_ROUTE = "/video/status"
VIDEO_MODELS_ROUTE = "/video/models"
VIDEO_CAPABILITY_PATH = "/v1/video/capability"
VIDEO_CAPABILITY_ALL_PATH = "/v1/video/capability/all"
VIDEO_CAPABILITY_DETAIL_PATH = "/v1/video/capability/detail/{model}"
VIDEO_GENERATION_TASK_ROUTE = "/video/tasks/{task_id}"
VIDEO_TASK_CANCEL_ROUTE = "/video/tasks/{task_id}/cancel"
VIDEO_SEEDANCE_WEBHOOK_ROUTE = "/video/webhooks/seedance"
VIDEO_GENERATIONS_PATH = "/v1/video/generations"
VIDEO_STATUS_PATH = "/v1/video/status"
VIDEO_MODELS_PATH = "/v1/video/models"
VIDEO_GENERATION_TASK_PATH = "/v1/video/tasks/{task_id}"
VIDEO_TASK_CANCEL_PATH = "/v1/video/tasks/{task_id}/cancel"
VIDEO_SEEDANCE_WEBHOOK_PATH = "/v1/video/webhooks/seedance"
VIDEO_KLING_WEBHOOK_ROUTE = "/video/webhooks/kling"
VIDEO_KLING_WEBHOOK_PATH = "/v1/video/webhooks/kling"
VIDEO_GENERATION_TASK_TABLE_NAME = "video_generation_task"
VIDEO_TASK_IDEMPOTENCY_HEADER = "Idempotency-Key"
VIDEO_TASK_IDEMPOTENCY_KEY_MAX_LENGTH = 200
VIDEO_GENERATION_LOGGER = "model_hub.video_generation"
VIDEO_TASK_WORKER_LOGGER = "model_hub.video_tasks.worker"
VIDEO_TASK_QUEUE_LOGGER = "model_hub.video_tasks.queue"

VIDEO_TASK_REDIS_NAMESPACE = "model_hub:video_tasks"
VIDEO_TASK_REDIS_STREAM_DEFAULT = f"{VIDEO_TASK_REDIS_NAMESPACE}:stream"
VIDEO_TASK_REDIS_CONSUMER_GROUP_DEFAULT = "video-workers"
VIDEO_TASK_REDIS_LOCK_PREFIX = f"{VIDEO_TASK_REDIS_NAMESPACE}:lock"
VIDEO_TASK_REDIS_STATUS_PREFIX = f"{VIDEO_TASK_REDIS_NAMESPACE}:status"
VIDEO_TASK_REDIS_CANCEL_PREFIX = f"{VIDEO_TASK_REDIS_NAMESPACE}:cancel"
VIDEO_TASK_REDIS_IDEMPOTENCY_PREFIX = f"{VIDEO_TASK_REDIS_NAMESPACE}:idempotency"
VIDEO_TASK_REDIS_CAPACITY_PREFIX = f"{VIDEO_TASK_REDIS_NAMESPACE}:capacity"

VIDEO_TASK_STREAM_FIELD_TASK_ID = "task_id"
VIDEO_TASK_STREAM_FIELD_TRACE_ID = "trace_id"
VIDEO_TASK_STREAM_FIELD_REQUEST_ID = "request_id"
VIDEO_TASK_STREAM_FIELD_ENQUEUED_AT_MS = "enqueued_at_ms"

VIDEO_TASK_CANCEL_FLAG_VALUE = "1"

VIDEO_TASK_HOT_STATUS_FIELD_STATUS = "status"
VIDEO_TASK_HOT_STATUS_FIELD_UPDATED_AT_MS = "updated_at_ms"
VIDEO_TASK_HOT_STATUS_FIELD_ERROR_CODE = "error_code"
VIDEO_TASK_HOT_STATUS_FIELD_ATTEMPT_COUNT = "attempt_count"

VIDEO_TASK_DEFAULT_PROVIDER_TIMEOUT_SECONDS = 900
VIDEO_TASK_DEFAULT_LOCK_TTL_SECONDS = 1200
VIDEO_TASK_DEFAULT_HOT_STATUS_TTL_SECONDS = 86_400
VIDEO_TASK_DEFAULT_CANCEL_TTL_SECONDS = 86_400
VIDEO_TASK_DEFAULT_IDEMPOTENCY_TTL_SECONDS = 86_400
VIDEO_TASK_DEFAULT_WORKER_CONCURRENCY = 1
VIDEO_TASK_DEFAULT_MAX_ATTEMPTS = 1
VIDEO_TASK_DEFAULT_POLL_BLOCK_MS = 5_000
VIDEO_TASK_DEFAULT_RECLAIM_MIN_IDLE_MS = 1_200_000
VIDEO_TASK_DEFAULT_RECLAIM_BATCH = 16
VIDEO_TASK_DEFAULT_ACTIVE_SLOT_TTL_SECONDS = 7_200
VIDEO_TASK_DEFAULT_CAPACITY_RETRY_DELAY_SECONDS = 10.0

# ---------------------------------------------------------------------------
# Pricing API (user-facing SQL ``pricing`` administration)
# ---------------------------------------------------------------------------
PRICING_ROUTE = "/pricing"
PRICING_ITEM_ROUTE = "/pricing/{pricing_id}"
PRICING_OPTIONS_ROUTE = "/pricing/options"
PRICING_PATH = "/v1/pricing"
PRICING_OPTIONS_PATH = "/v1/pricing/options"
DEFAULT_PRICING_PAGE = 1
DEFAULT_PRICING_PAGE_SIZE = 20
MAX_PRICING_PAGE_SIZE = 100
DEFAULT_PRICING_CURRENCY = "CNY"

# ---------------------------------------------------------------------------
# Global model catalog API (``model_catalog`` administration)
# ---------------------------------------------------------------------------
MODEL_CATALOG_TABLE_NAME = "model_catalog"
MODEL_CATALOG_PROVIDER_MODEL_UNIQUE_KEY = "uk_model_catalog_provider_model"
MODEL_CATALOG_ROUTE = "/model-catalog"
MODEL_CATALOG_ITEM_ROUTE = "/model-catalog/{catalog_uuid}"
MODEL_CATALOG_PATH = "/v1/model-catalog"
DEFAULT_MODEL_CATALOG_PAGE = 1
DEFAULT_MODEL_CATALOG_PAGE_SIZE = 20
MAX_MODEL_CATALOG_PAGE_SIZE = 100
MODEL_CATALOG_PUBLIC_BADGES_ROUTE = "/model-catalog/public-badges"
MODEL_CATALOG_PUBLIC_BADGES_PATH = "/v1/model-catalog/public-badges"

# ---------------------------------------------------------------------------
# Model vendor (brand) registry (migration 134) + public price list
# ---------------------------------------------------------------------------
# A vendor is the *brand* shown on the website price page, not the upstream
# channel (``model_catalog.provider``). Every value here is data shape only:
# no vendor names, no per-model rules.
MODEL_VENDOR_TABLE_NAME = "model_vendor"
MODEL_VENDOR_ROUTE = "/model-vendors"
MODEL_VENDOR_ITEM_ROUTE = "/model-vendors/{vendor_id}"
MODEL_VENDOR_PATH = "/v1/model-vendors"
MODEL_VENDOR_ID_PATTERN = r"^[a-z0-9][a-z0-9-]{1,31}$"
MODEL_VENDOR_ID_MAX_LENGTH = 32
MODEL_VENDOR_NAME_MAX_LENGTH = 100
MODEL_VENDOR_LOGO_URL_MAX_LENGTH = 500
MODEL_VENDOR_STATUS_ACTIVE = "active"
MODEL_VENDOR_STATUS_INACTIVE = "inactive"
MODEL_VENDOR_STATUSES: tuple[str, ...] = (
    MODEL_VENDOR_STATUS_ACTIVE,
    MODEL_VENDOR_STATUS_INACTIVE,
)
MODEL_VENDOR_DEFAULT_SORT_ORDER = 1000
MODEL_VENDOR_LOGO_URL_SCHEME = "https://"
# Accepted only when ``MODEL_VENDOR_LOGO_ALLOW_HTTP`` is on, which
# production-class deployments refuse at startup (test servers whose
# logo host has no TLS).
MODEL_VENDOR_LOGO_URL_HTTP_SCHEME = "http://"
MODEL_CATALOG_VENDOR_FK_NAME = "fk_model_catalog_vendor_id"
MODEL_VENDOR_PKEY_NAME = "model_vendor_pkey"
MODEL_CATALOG_DISPLAY_NAME_EN_MAX_LENGTH = 200

# Default public badge whitelist; a deployment overrides it with
# ``MODEL_PUBLIC_BADGES`` (JSON array of {key,label,label_en}). Badges are
# display semantics only, never vendor names.
DEFAULT_MODEL_PUBLIC_BADGES: tuple[tuple[str, str, str], ...] = (
    ("new", "新品", "New"),
    ("beta", "公测", "Beta"),
)
MODEL_PUBLIC_BADGE_KEY_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,31}$"

# Currencies a pricing row / a deployment may be denominated in (alignment
# r1 §5.1). One deployment uses one currency (``PRICING_DEFAULT_CURRENCY``).
PRICING_CURRENCY_WHITELIST: tuple[str, ...] = ("CNY", "USD")

# Minimum fraction digits a price is displayed with, per currency
# (``PRICING_CURRENCY_MIN_FRACTION_DIGITS``, JSON object merged over this
# default). Clients pad with zeros up to it and never round; it is sent on
# the price list / admin pricing / admin catalog detail so the website and
# the admin console share one setting. A currency without an entry uses
# the fallback. Values are limited to 0..MAX (the website plugin's range).
DEFAULT_PRICING_CURRENCY_MIN_FRACTION_DIGITS: tuple[tuple[str, int], ...] = (
    ("CNY", 0),
    ("USD", 2),
)
PRICING_MIN_FRACTION_DIGITS_FALLBACK = 2
PRICING_MIN_FRACTION_DIGITS_MAX = 8

# Public price list (``GET /v1/llm/model-prices``).
MODEL_PRICES_DOMAIN_LLM = "llm"
MODEL_PRICES_DOMAIN_IMAGE = "image"
MODEL_PRICES_DOMAIN_ALL = "all"
# ``?currency=`` guard: an ISO 4217 style code; the value must equal the
# deployment currency (otherwise 422 ``MODEL_PRICES_CURRENCY_NOT_SERVED``).
MODEL_PRICES_CURRENCY_PATTERN = r"^[A-Z]{3}$"
DEFAULT_MODEL_PRICES_CACHE_MAX_AGE_SECONDS = 300
DEFAULT_MODEL_PRICES_RATE_LIMIT_PER_MINUTE = 60

# ---------------------------------------------------------------------------
# Dedicated API pool + company assignment (migration 038)
# ---------------------------------------------------------------------------
# ``api_pool`` groups several upstream credentials (``api_pool_key``)
# behind one stable ``pool_code`` so a quantity of keys can be
# allocated to specific companies via ``company_api_pool_assignment``.
# A ``model_config`` row binds to a pool through ``api_pool_uuid``; the
# request pipeline (public-models filter + messages guard + key
# selector) treats a non-null binding as a *dedicated* model that only
# the assigned companies may list and call. The three table names are
# referenced from the ORM mappings and SQL fixtures, the unique-key
# names from the repository ``IntegrityError`` translation.
API_POOL_TABLE_NAME = "api_pool"
API_POOL_KEY_TABLE_NAME = "api_pool_key"
COMPANY_API_POOL_ASSIGNMENT_TABLE_NAME = "company_api_pool_assignment"
API_POOL_CODE_UNIQUE_KEY = "uk_api_pool_pool_code"
API_POOL_KEY_KEY_ID_UNIQUE_KEY = "uk_api_pool_key_key_id"
COMPANY_API_POOL_ASSIGNMENT_UNIQUE_KEY = "uk_company_api_pool_assignment"

# Lifecycle values shared by the three new tables. Deletes are soft:
# the row flips to ``inactive`` so historical bindings stay auditable
# and the unique constraints keep spanning every status.
API_POOL_STATUS_ACTIVE = "active"
API_POOL_STATUS_INACTIVE = "inactive"

# ``access_scope`` discriminator surfaced by the LLM model / public
# model APIs. ``public`` models carry no dedicated pool; ``dedicated``
# models bind ``model_config.api_pool_uuid`` and are company-gated.
ACCESS_SCOPE_PUBLIC = "public"
ACCESS_SCOPE_DEDICATED = "dedicated"

# Admin CRUD routes for the dedicated-pool surface. Router decorators
# use the ``*_ROUTE`` segments (mounted under ``/v1``); clients / docs /
# tests use the ``*_PATH`` full paths.
API_POOLS_ROUTE = "/admin/api-pools"
API_POOL_ITEM_ROUTE = "/admin/api-pools/{pool_uuid}"
API_POOL_KEYS_ROUTE = "/admin/api-pools/{pool_uuid}/keys"
API_POOL_KEY_ITEM_ROUTE = "/admin/api-pools/{pool_uuid}/keys/{key_id}"
API_POOL_ASSIGNMENTS_ROUTE = "/admin/api-pools/{pool_uuid}/assignments"
API_POOL_ASSIGNMENT_ITEM_ROUTE = "/admin/api-pools/{pool_uuid}/assignments/{company_uuid}"
API_POOLS_PATH = "/v1/admin/api-pools"
DEFAULT_API_POOL_PAGE = 1
DEFAULT_API_POOL_PAGE_SIZE = 20
MAX_API_POOL_PAGE_SIZE = 100

# ---------------------------------------------------------------------------
# Model successor registry (migration 131)
# ---------------------------------------------------------------------------
# ``model_successor`` records "retired ``from_model_id`` is taken over by
# ``to_model_id``". ``company_uuid IS NULL`` rows apply to every company.
# ``priority`` is ascending (smaller wins). The public-models API trims the
# rows per caller company and surfaces them as top-level ``successors``.
MODEL_SUCCESSOR_TABLE_NAME = "model_successor"
MODEL_SUCCESSOR_STATUS_ACTIVE = "active"
MODEL_SUCCESSOR_STATUS_INACTIVE = "inactive"
MODEL_SUCCESSOR_DEFAULT_PRIORITY = 100

# ---------------------------------------------------------------------------
# Settings defaults of the server's signed company scope claims
# ---------------------------------------------------------------------------
# Kept here so ``Settings`` does not import the claim module (the Me core does
# not ship it); ``app.config.company_scope_constants`` re-exports them.
COMPANY_SCOPE_DEFAULT_AUDIENCE = "model-hub"
COMPANY_SCOPE_DEFAULT_DAB_SERVICE_ID = "dab"
COMPANY_SCOPE_DEFAULT_MAX_TTL_SECONDS = 120
COMPANY_SCOPE_DEFAULT_CLOCK_SKEW_SECONDS = 30
