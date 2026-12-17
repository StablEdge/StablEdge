"""Constants of the Me local core (routes, headers, error codes, limits)."""

from __future__ import annotations

from typing import Final

# ----- process / startup -----
LITE_PLUGIN_API_VERSION: Final[int] = 1
LITE_DEFAULT_HOST: Final[str] = "127.0.0.1"
LITE_READY_EVENT: Final[str] = "ready"
LITE_SECRETS_STDIN_TIMEOUT_SECONDS: Final[float] = 10.0
LITE_TOKEN_MIN_LENGTH: Final[int] = 32
LITE_TOKEN_MAX_LENGTH: Final[int] = 256
LITE_GENERATED_TOKEN_BYTES: Final[int] = 32
LITE_LOCAL_SERVICE_ID: Final[str] = "me-local"

# Exit codes (alignment draft §6.1).
EXIT_OK: Final[int] = 0
EXIT_DATA_DIR_UNAVAILABLE: Final[int] = 2
EXIT_PORT_OR_LOCK_BUSY: Final[int] = 3
EXIT_SECRETS_INVALID: Final[int] = 4
# core.db was written by a newer core; the host should ask for an upgrade, not retry.
EXIT_CORE_DB_TOO_NEW: Final[int] = 5
# Stable stderr marker for the same case: ``me-core: CORE_DB_TOO_NEW: ...``.
CORE_DB_TOO_NEW: Final[str] = "CORE_DB_TOO_NEW"

# ----- data directory layout -----
CONFIG_FILE_NAME: Final[str] = "config.yaml"
PROVIDERS_DIR_NAME: Final[str] = "providers"
DATA_DIR_NAME: Final[str] = "data"
CORE_DB_FILE_NAME: Final[str] = "core.db"
CORE_LOCK_FILE_NAME: Final[str] = "core.lock"
FILES_DIR_NAME: Final[str] = "files"
LOGS_DIR_NAME: Final[str] = "logs"
SECRETS_DIR_NAME: Final[str] = "secrets"
TOKENS_FILE_NAME: Final[str] = "tokens.json"
TRUST_FILE_NAME: Final[str] = "trust.json"

# ----- keychain (credential source a) -----
KEYRING_SERVICE_NAME: Final[str] = "stabledge-me-core"

# ----- routes -----
LITE_HEALTH_ROUTE: Final[str] = "/v1/health"
LITE_CONFIG_PREFIX: Final[str] = "/v1/config"
LITE_SYSTEM_PREFIX: Final[str] = "/v1/lite"
LITE_USAGE_PREFIX: Final[str] = "/v1/usage"
LITE_USAGE_RECORDS_ROUTE: Final[str] = "/v1/usage/records"
LITE_FILE_ROUTE_TEMPLATE: Final[str] = "/v1/files/{file_id}"
LITE_FILE_CONTENT_ROUTE_TEMPLATE: Final[str] = "/v1/files/{file_id}/content"

# ----- request headers -----
HEADER_AUTHORIZATION: Final[str] = "authorization"
HEADER_X_API_KEY: Final[str] = "x-api-key"
HEADER_USAGE_CONVERSATION_ID: Final[str] = "x-usage-conversation-id"
HEADER_USAGE_PURPOSE: Final[str] = "x-usage-purpose"
# Desktop's combined form: ``<thread_id>`` or ``<thread_id>:<kind>`` (ASR: ``asr:<source>``).
HEADER_USAGE_TAG: Final[str] = "x-usage-tag"
USAGE_HEADER_MAX_LENGTH: Final[int] = 128
# Run the call only on this config revision (``active_revision``), pinned throughout.
HEADER_EXPECTED_CONFIG_REVISION: Final[str] = "x-expected-config-revision"

# ----- capability list of this core (``GET /v1/config/status`` ``features``) -----
# ``CallContext.expected_config_revision`` on ``MeCore.messages`` is honoured.
FEATURE_EXPECTED_CONFIG_REVISION: Final[str] = "expected_config_revision"
# ``CallContext.max_upstream_attempts`` on ``MeCore.messages`` is enforced, and
# ``GET /v1/config/effective/models/{model_id}`` publishes the per-call bound.
FEATURE_MAX_UPSTREAM_ATTEMPTS: Final[str] = "max_upstream_attempts"
CORE_FEATURES: Final[tuple[str, ...]] = (
    FEATURE_EXPECTED_CONFIG_REVISION,
    FEATURE_MAX_UPSTREAM_ATTEMPTS,
)

# ----- error codes (local to the Me core; the server ErrorCodeEnum is untouched) -----
LITE_AUTH_REQUIRED: Final[str] = "LOCAL_AUTH_REQUIRED"
LITE_AUTH_FAILED: Final[str] = "LOCAL_AUTH_FAILED"
LITE_AUTH_FORBIDDEN: Final[str] = "LOCAL_AUTH_FORBIDDEN"
MODEL_CONFIG_INVALID: Final[str] = "MODEL_CONFIG_INVALID"
MODEL_CONFIG_REVISION_CONFLICT: Final[str] = "MODEL_CONFIG_REVISION_CONFLICT"
MODEL_CONFIG_NOT_FOUND: Final[str] = "MODEL_CONFIG_NOT_FOUND"
MODEL_CONFIG_CONFLICT: Final[str] = "MODEL_CONFIG_CONFLICT"
CREDENTIAL_IN_USE: Final[str] = "CREDENTIAL_IN_USE"
IDEMPOTENCY_REQUEST_IN_PROGRESS: Final[str] = "IDEMPOTENCY_REQUEST_IN_PROGRESS"
LITE_FILE_NOT_FOUND: Final[str] = "FILE_NOT_FOUND"
LITE_USAGE_QUERY_INVALID: Final[str] = "VALIDATION_ERROR"
LITE_VALIDATION_ERROR: Final[str] = "VALIDATION_ERROR"
# A key would be sent to an origin the user never approved for it (§4.6).
ORIGIN_NOT_TRUSTED: Final[str] = "ORIGIN_NOT_TRUSTED"
# The expected config revision is not the active one (409, nothing sent).
CONFIG_REVISION_MISMATCH: Final[str] = "CONFIG_REVISION_MISMATCH"
# An expected config revision on a call that does not support it (400).
CONFIG_REVISION_UNSUPPORTED: Final[str] = "CONFIG_REVISION_UNSUPPORTED"
# The pinned snapshot gives the model no upstream request bound (422, nothing sent).
UPSTREAM_ATTEMPTS_UNBOUNDED: Final[str] = "UPSTREAM_ATTEMPTS_UNBOUNDED"
# A call stopped before its next upstream request: the per-call cap was used up.
UPSTREAM_ATTEMPT_LIMIT_REACHED: Final[str] = "UPSTREAM_ATTEMPT_LIMIT_REACHED"
# A malformed ``CallContext`` field, such as a non-positive ``max_upstream_attempts`` (400).
INVALID_CALL_CONTEXT: Final[str] = "INVALID_CALL_CONTEXT"

# ----- key -> origin trust (§4.6 "Key 绑定地址") -----
TRUST_SCHEMA_VERSION: Final[int] = 1
ORIGINS_PER_CALL_MAX: Final[int] = 20
ORIGINS_PER_KEY_MAX: Final[int] = 50

# ----- error responses (§11 Q5 / Q6) -----
HEADER_RETRY_AFTER: Final[str] = "Retry-After"
# 503 load-shedding refusals: the client may retry shortly.
LOAD_SHEDDING_RETRY_AFTER_SECONDS: Final[int] = 2
LOAD_SHEDDING_ERROR_CODES: Final[frozenset[str]] = frozenset(
    {
        "ASR_TASK_QUEUE_FULL",
        "IMAGE_QUEUE_FULL",
        "VIDEO_QUEUE_FULL",
        "IDEMPOTENCY_REQUEST_IN_PROGRESS",
    }
)

# ----- image / video files (batch 4, §11.4 five / six) -----
MIB: Final[int] = 1024 * 1024
REFERENCE_FILE_MAX_BYTES: Final[int] = 20 * MIB
REFERENCE_TOTAL_MAX_BYTES: Final[int] = 64 * MIB
RESULT_IMAGE_MAX_BYTES: Final[int] = 50 * MIB
RESULT_VIDEO_MAX_BYTES: Final[int] = 2048 * MIB
# Read size for local files and result downloads; a multiple of 3 so each
# chunk base64-encodes without padding.
MEDIA_CHUNK_BYTES: Final[int] = 3 * 256 * 1024
RESULT_DOWNLOAD_TIMEOUT_SECONDS: Final[float] = 300.0
REFERENCE_FILE_TOO_LARGE: Final[str] = "REFERENCE_FILE_TOO_LARGE"
REFERENCE_FILE_INVALID: Final[str] = "REFERENCE_FILE_INVALID"
LOCAL_VIDEO_REFERENCE_UNSUPPORTED: Final[str] = "LOCAL_VIDEO_REFERENCE_UNSUPPORTED"
RESULT_FILE_TOO_LARGE: Final[str] = "RESULT_FILE_TOO_LARGE"
RESULT_FILE_DOWNLOAD_FAILED: Final[str] = "RESULT_FILE_DOWNLOAD_FAILED"
FILE_KIND_IMAGE_RESULT: Final[str] = "image_result"
FILE_KIND_VIDEO_RESULT: Final[str] = "video_result"
FILE_KIND_IMAGE_REFERENCE: Final[str] = "image_reference"
# Unfinished tasks per surface beyond which submits get 503 *_QUEUE_FULL (§11.4 seven).
MEDIA_QUEUE_MAX_UNFINISHED: Final[int] = 100
IMAGE_QUEUE_FULL: Final[str] = "IMAGE_QUEUE_FULL"
VIDEO_QUEUE_FULL: Final[str] = "VIDEO_QUEUE_FULL"
MODEL_CAPABILITY_UNSUPPORTED: Final[str] = "MODEL_CAPABILITY_UNSUPPORTED"
QUANTITY_UNIT_IMAGE: Final[str] = "image"
QUANTITY_UNIT_SECOND: Final[str] = "second"

# ----- config -----
CONFIG_SCHEMA_VERSION: Final[int] = 1
# Bumped when provider-types / pricing-schema change incompatibly (contract v0.2 §1).
CONFIG_FORM_SCHEMA_VERSION: Final[int] = 1
LOCALE_ZH_CN: Final[str] = "zh-CN"
LOCALE_EN_US: Final[str] = "en-US"
HEADER_CONTENT_LANGUAGE: Final[str] = "Content-Language"
# ----- connection test (§3.4, contract v0.2 §5) -----
CONFIG_TEST_TIMEOUT_SECONDS: Final[float] = 20.0
# Smallest output budget every supported upstream accepts (OpenAI Responses: >= 16).
CONFIG_TEST_MAX_TOKENS: Final[int] = 16
CONFIG_TEST_PROMPT: Final[str] = "ping"
CONFIG_TEST_RETRY_AFTER_SECONDS: Final[int] = 1
USAGE_PURPOSE_CONFIG_TEST: Final[str] = "config_test"
CONFIG_RELOAD_POLL_SECONDS: Final[float] = 1.0
CONFIG_DOCUMENT_MAX_BYTES: Final[int] = 1024 * 1024
DEFAULT_TASK_RETENTION_DAYS: Final[int] = 7
DEFAULT_USAGE_RETENTION_DAYS: Final[int] = 365
DEFAULT_DISPLAY_CURRENCY: Final[str] = "CNY"
DEFAULT_MAX_REQUEST_BODY_MIB: Final[int] = 72
RETENTION_SWEEP_INTERVAL_SECONDS: Final[float] = 3600.0

# ----- usage ledger -----
USAGE_RECORDS_DEFAULT_LIMIT: Final[int] = 100
USAGE_RECORDS_MAX_LIMIT: Final[int] = 1000
USAGE_EXPORT_MAX_ROWS: Final[int] = 100_000
PRICING_STATUS_PRICED: Final[str] = "priced"
PRICING_STATUS_UNPRICED: Final[str] = "unpriced"
USAGE_OUTCOME_SUCCESS: Final[str] = "success"
USAGE_OUTCOME_ERROR: Final[str] = "error"
MODALITY_LLM: Final[str] = "llm"
MODALITY_IMAGE: Final[str] = "image"
MODALITY_VIDEO: Final[str] = "video"
MODALITY_VOICE: Final[str] = "voice"
MODALITIES: Final[frozenset[str]] = frozenset(
    {MODALITY_LLM, MODALITY_IMAGE, MODALITY_VIDEO, MODALITY_VOICE}
)

# ----- provider presets / model discovery (Me model page, data structure v0.2) -----
PROVIDER_PRESETS_SCHEMA_VERSION: Final[int] = 1
MODEL_DISCOVERY_TIMEOUT_SECONDS: Final[float] = 10.0
MODEL_DISCOVERY_MAX_BYTES: Final[int] = 4 * MIB
MODEL_DISCOVERY_MAX_MODELS: Final[int] = 500
MODEL_DISCOVERY_MAX_REDIRECTS: Final[int] = 3
MODEL_DISCOVERY_PAGE_LIMIT: Final[int] = 1000
MODEL_DISCOVERY_MAX_PAGES: Final[int] = 5
MODEL_DISCOVERY_DETAIL_CONCURRENCY: Final[int] = 4
MODEL_DISCOVERY_DETAIL_TIMEOUT_SECONDS: Final[float] = 3.0
MODEL_DISCOVERY_DETAIL_MAX: Final[int] = 50
MODELS_BULK_MAX: Final[int] = 500
MODEL_LIST_NOT_SUPPORTED: Final[str] = "MODEL_LIST_NOT_SUPPORTED"
MODEL_LIST_BAD_RESPONSE: Final[str] = "MODEL_LIST_BAD_RESPONSE"
MODEL_LIST_UNKNOWN_PRESET: Final[str] = "MODEL_LIST_UNKNOWN_PRESET"
