# Define unified error code enum
from enum import Enum


class ErrorCodeEnum(str, Enum):
    VALIDATION_ERROR = "VALIDATION_ERROR"
    VALIDATION_UNSUPPORTED_FIELD = "VALIDATION_UNSUPPORTED_FIELD"
    UNSUPPORTED_CONTENT_BLOCK_TYPE = "UNSUPPORTED_CONTENT_BLOCK_TYPE"
    UNSUPPORTED_MEDIA_TYPE = "UNSUPPORTED_MEDIA_TYPE"
    FILE_ID_NOT_SUPPORTED = "FILE_ID_NOT_SUPPORTED"
    CONFIG_ERROR = "CONFIG_ERROR"
    MODEL_NOT_FOUND = "MODEL_NOT_FOUND"
    MODEL_NOT_CALLABLE = "MODEL_NOT_CALLABLE"
    PROVIDER_KEY_UNAVAILABLE = "PROVIDER_KEY_UNAVAILABLE"
    PROVIDER_RATE_LIMITED = "PROVIDER_RATE_LIMITED"
    PROVIDER_RESPONSE_INCOMPLETE = "PROVIDER_RESPONSE_INCOMPLETE"
    PROVIDER_CALL_FAILED = "PROVIDER_CALL_FAILED"
    # Fine-grained upstream transport / capacity failures (2026-09-10 error
    # review). All of them are retryable at the credential-failover layer;
    # the HTTP projection lives in ``app/api/error_handlers.py``:
    #   ``PROVIDER_CONNECT_TIMEOUT``       TCP/TLS connect timed out       -> 504
    #   ``PROVIDER_READ_TIMEOUT``          upstream accepted but went silent -> 504
    #   ``PROVIDER_CONNECTION_FAILED``     DNS / refused / reset on connect -> 502
    #   ``PROVIDER_UPSTREAM_DISCONNECTED`` upstream closed mid-response     -> 502
    #   ``PROVIDER_OVERLOADED``            upstream said overloaded / busy  -> 503
    PROVIDER_CONNECT_TIMEOUT = "PROVIDER_CONNECT_TIMEOUT"
    PROVIDER_READ_TIMEOUT = "PROVIDER_READ_TIMEOUT"
    PROVIDER_CONNECTION_FAILED = "PROVIDER_CONNECTION_FAILED"
    PROVIDER_UPSTREAM_DISCONNECTED = "PROVIDER_UPSTREAM_DISCONNECTED"
    PROVIDER_OVERLOADED = "PROVIDER_OVERLOADED"
    # Upstream reported that the credential's quota / balance / billing is
    # exhausted (HTTP 402, billing-type error bodies, quota wording; see
    # ``app/providers/llm/upstream_quota_policy.py``). Retryable *inside* the
    # gateway so credential failover moves on to the next key, but once every
    # candidate is spent it is surfaced as HTTP 503 and never retryable for
    # callers (stream error frames carry ``retryable=false``).
    PROVIDER_QUOTA_EXHAUSTED = "PROVIDER_QUOTA_EXHAUSTED"
    # Image domain (0.4.5): the upstream call may already have been
    # delivered (read / write timeout, remote protocol error, total
    # per-call budget exhausted) so it is NOT retried in place and NOT
    # failed over to another credential -- a retry could bill twice.
    # Mapped to HTTP 504; never part of the worker retry whitelist.
    PROVIDER_TIMEOUT = "PROVIDER_TIMEOUT"
    # Upstream rejected the request because its input exceeds the model's
    # context window (generic rules in
    # ``app/providers/llm/context_length_policy.py``). Never failed over to
    # another key and never retryable: the same payload fails everywhere.
    # HTTP 400; ``upstream_error`` may carry ``original_error_code`` /
    # ``context_window_tokens`` / ``estimated_tokens``.
    CONTEXT_LENGTH_EXCEEDED = "CONTEXT_LENGTH_EXCEEDED"
    # Request-shape error detected locally before any upstream call: the
    # conversation history has ``tool_use`` blocks without a matching
    # ``tool_result`` in the next message (or vice versa). Mapped to HTTP 400.
    INVALID_TOOL_HISTORY = "INVALID_TOOL_HISTORY"
    MCP_SERVER_NOT_CONFIGURED = "MCP_SERVER_NOT_CONFIGURED"
    MCP_UNSUPPORTED = "MCP_UNSUPPORTED"
    MCP_DISCOVERY_FAILED = "MCP_DISCOVERY_FAILED"
    MCP_TOOL_CALL_FAILED = "MCP_TOOL_CALL_FAILED"
    MCP_TIMEOUT = "MCP_TIMEOUT"
    MCP_TOOL_LOOP_LIMIT = "MCP_TOOL_LOOP_LIMIT"
    # Image domain-specific semantic errors (no IMAGE_* namespace prefix; same
    # style as MODEL_NOT_FOUND). Future video/audio domain-specific errors will
    # follow the same "semantic-name-without-prefix" convention.
    REFERENCE_IMAGE_FETCH_FAILED = "REFERENCE_IMAGE_FETCH_FAILED"
    IMAGE_OUTPUT_EMPTY = "IMAGE_OUTPUT_EMPTY"
    IMAGE_OUTPUT_MALFORMED = "IMAGE_OUTPUT_MALFORMED"
    # Image vendor errors mapped to hub-side semantics. Every
    # image provider uses the three codes below; later provider migrations reuse them rather than
    # adding vendor-prefixed codes.
    # ``IMAGE_CONTENT_FILTERED``: vendor blocked the request or response
    #   on safety grounds (Azure ``content_filter`` / Vertex
    #   ``BlockedReason``). Mapped to HTTP 422.
    # ``MODEL_NOT_AVAILABLE``: vendor recognised the request shape but
    #   the requested model / deployment is not available for the active
    #   credential (Azure 404 deployment-not-found / Vertex 404 model
    #   metadata). Mapped to HTTP 404.
    # ``PROVIDER_AUTH_FAILED``: vendor rejected the credential as
    #   invalid / expired (Azure 401 / 403, Vertex INVALID_API_KEY).
    #   Mapped to HTTP 401.
    IMAGE_CONTENT_FILTERED = "IMAGE_CONTENT_FILTERED"
    MODEL_NOT_AVAILABLE = "MODEL_NOT_AVAILABLE"
    PROVIDER_AUTH_FAILED = "PROVIDER_AUTH_FAILED"
    # Image generation result persistence failure. Triggered when
    # the OSS upload succeeded but the in-memory / SQL record write
    # failed, or when the OSS upload itself failed.
    # The application service surfaces this code as HTTP 502 because the
    # upstream provider call already succeeded — the failure is hub-side
    # persistence, not vendor unreachability. Operators rely on this
    # code to identify orphan OSS object risk.
    IMAGE_OSS_PERSIST_FAILED = "IMAGE_OSS_PERSIST_FAILED"
    # Reserved routes whose capability has not been implemented yet.
    # Mapped to HTTP 501 in ``app/api/error_handlers.py``. Used by
    # /v1/image/edits and /v1/image/vision stubs.
    CAPABILITY_NOT_IMPLEMENTED = "CAPABILITY_NOT_IMPLEMENTED"
    # Internal admin-token guards on ``/v1/pricing`` and
    # ``/v1/image/model-endpoints`` (writes only). Both codes map to
    # HTTP 401. ``ADMIN_AUTH_REQUIRED`` means the caller did not
    # present a token; ``ADMIN_AUTH_FAILED`` means a token was
    # present but did not match the configured value.
    ADMIN_AUTH_REQUIRED = "ADMIN_AUTH_REQUIRED"
    ADMIN_AUTH_FAILED = "ADMIN_AUTH_FAILED"
    COMPANY_SCOPE_AUTH_REQUIRED = "COMPANY_SCOPE_AUTH_REQUIRED"
    COMPANY_SCOPE_AUTH_FAILED = "COMPANY_SCOPE_AUTH_FAILED"
    COMPANY_SCOPE_FORBIDDEN = "COMPANY_SCOPE_FORBIDDEN"
    # Asynchronous image task surface (long-running generations / edits).
    # ``IMAGE_JOB_NOT_FOUND`` is mapped to HTTP 404 by callers and
    # surfaces ``GET /v1/image/tasks/{task_id}`` /
    # ``POST /v1/image/tasks/{task_id}/cancel`` requests against an
    # unknown ``task_id``. ``IMAGE_JOB_QUEUE_UNAVAILABLE`` is mapped to
    # HTTP 503 and surfaces when the queue / Redis layer is not
    # reachable so the submit API fails fast rather than leaving the
    # row in a half-submitted state. The error code names keep the
    # internal ``IMAGE_JOB`` prefix because the domain / DB / Redis
    # layers are still job-centric; the projection layer is the only
    # place where the public ``task`` semantic is materialised.
    IMAGE_JOB_NOT_FOUND = "IMAGE_JOB_NOT_FOUND"
    IMAGE_JOB_QUEUE_UNAVAILABLE = "IMAGE_JOB_QUEUE_UNAVAILABLE"
    # Dedicated API pool surface (migration 038). The admin CRUD APIs
    # and the request-pipeline access guard raise these instead of bare
    # ``HTTPException`` so the error envelope stays uniform:
    # ``API_POOL_NOT_FOUND`` (HTTP 404) is the missing pool / key /
    # assignment lookup; ``API_POOL_CONFLICT`` (HTTP 409) is a duplicate
    # ``pool_code`` / ``key_id`` / ``(company_uuid, pool_uuid)`` insert;
    # ``API_POOL_ACCESS_DENIED`` (HTTP 403) is a company calling a
    # dedicated model without an active assignment to the bound pool.
    API_POOL_NOT_FOUND = "API_POOL_NOT_FOUND"
    API_POOL_CONFLICT = "API_POOL_CONFLICT"
    API_POOL_ACCESS_DENIED = "API_POOL_ACCESS_DENIED"
    PRICING_POLICY_INVALID = "PRICING_POLICY_INVALID"
    PRICING_POLICY_REVISION_CONFLICT = "PRICING_POLICY_REVISION_CONFLICT"
    CONTEXT_TIER_NOT_ENABLED = "CONTEXT_TIER_NOT_ENABLED"
    CONTEXT_TIER_NOT_FOUND = "CONTEXT_TIER_NOT_FOUND"
    CONTEXT_TIER_LIMIT_EXCEEDED = "CONTEXT_TIER_LIMIT_EXCEEDED"
    LLM_CONFIGURATION_NOT_FOUND = "LLM_CONFIGURATION_NOT_FOUND"
    LLM_CONFIGURATION_REVISION_CONFLICT = "LLM_CONFIGURATION_REVISION_CONFLICT"
    LLM_CONFIGURATION_IDEMPOTENCY_CONFLICT = "LLM_CONFIGURATION_IDEMPOTENCY_CONFLICT"
    LLM_CONFIGURATION_WRITES_DISABLED = "LLM_CONFIGURATION_WRITES_DISABLED"
    LLM_CONFIGURATION_INVALID = "LLM_CONFIGURATION_INVALID"
    LLM_CONFIGURATION_CONFLICT = "LLM_CONFIGURATION_CONFLICT"
    LLM_CONFIGURATION_CREDENTIAL_INVALID = "LLM_CONFIGURATION_CREDENTIAL_INVALID"
    IDEMPOTENCY_KEY_REUSED = "IDEMPOTENCY_KEY_REUSED"
    IDEMPOTENCY_REQUEST_IN_PROGRESS = "IDEMPOTENCY_REQUEST_IN_PROGRESS"
    IDEMPOTENCY_RETRY_UNSAFE = "IDEMPOTENCY_RETRY_UNSAFE"
    IDEMPOTENCY_STREAM_NOT_REPLAYABLE = "IDEMPOTENCY_STREAM_NOT_REPLAYABLE"
    IDEMPOTENCY_KEY_EXPIRED = "IDEMPOTENCY_KEY_EXPIRED"
    # Asynchronous video task surface. These mirror the image task
    # semantics while keeping video-domain failures distinguishable in
    # logs, API responses, and production smoke tests.
    VIDEO_TASK_NOT_FOUND = "VIDEO_TASK_NOT_FOUND"
    VIDEO_TASK_QUEUE_UNAVAILABLE = "VIDEO_TASK_QUEUE_UNAVAILABLE"
    VIDEO_TASK_PERSIST_FAILED = "VIDEO_TASK_PERSIST_FAILED"
    VIDEO_OSS_PERSIST_FAILED = "VIDEO_OSS_PERSIST_FAILED"
    # Asynchronous ASR task surface (``/v1/asr/task/*``); mapped to HTTP 404
    # for unknown task ids and for tasks owned by another company.
    ASR_TASK_NOT_FOUND = "ASR_TASK_NOT_FOUND"
    # Stored in ``asr_task.error_code`` (never an HTTP response) when a task is
    # failed by a gateway shutdown or an expired worker lease.
    ASR_TASK_INTERRUPTED = "ASR_TASK_INTERRUPTED"
    # HTTP 503: this gateway process already holds the maximum number of
    # waiting tasks for the requested ASR model (slots x 5).
    ASR_TASK_QUEUE_FULL = "ASR_TASK_QUEUE_FULL"
    # Model vendor (brand) registry, migration 134 (``/v1/model-vendors``).
    # ``MODEL_VENDOR_CONFLICT`` (409): duplicate ``vendor_id`` on create.
    # ``MODEL_VENDOR_IN_USE`` (409): delete refused while catalog rows still
    # reference the vendor (the message carries ``catalog_count``).
    MODEL_VENDOR_NOT_FOUND = "MODEL_VENDOR_NOT_FOUND"
    MODEL_VENDOR_CONFLICT = "MODEL_VENDOR_CONFLICT"
    MODEL_VENDOR_IN_USE = "MODEL_VENDOR_IN_USE"
    # Public price list (``GET /v1/llm/model-prices``): per-IP limit (429).
    MODEL_PRICES_RATE_LIMITED = "MODEL_PRICES_RATE_LIMITED"
    # Public price list: ``?currency=`` is not the deployment currency (422).
    MODEL_PRICES_CURRENCY_NOT_SERVED = "MODEL_PRICES_CURRENCY_NOT_SERVED"
