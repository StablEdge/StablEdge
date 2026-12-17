"""Single-source constants for the ASR (speech recognition) domain.

Migrated from the standalone FunASR service scripts
(``FunASR/script/funasr_api1.py``). Route segments keep the original
hyphenated shape (``/asr/text-spk``) by explicit product decision so
existing callers only change the host and the ``/v1`` prefix.
"""

import string

# ---------------------------------------------------------------------------
# Public routes (mounted under ``/v1`` by ``app.main``)
# ---------------------------------------------------------------------------
ASR_IS_RUNNING_ROUTE = "/asr/is_running"
ASR_TEXT_ROUTE = "/asr/text"
ASR_TEXT_SPK_ROUTE = "/asr/text-spk"
ASR_TEXT_SPK_TIME_ROUTE = "/asr/text-spk-time"
ASR_TASK_LIST_ROUTE = "/asr/task/list"
ASR_TASK_DETAIL_ROUTE = "/asr/task/{task_id}"
ASR_TASK_CANCEL_ROUTE = "/asr/task/cancel/{task_id}"
# Model catalog / endpoint management;
# new routes use underscores.
ASR_PROVIDER_MODELS_ROUTE = "/asr/provider_models"
ASR_MODELS_ROUTE = "/asr/models"
ASR_MODEL_ENDPOINTS_ROUTE = "/asr/model_endpoints"

# ---------------------------------------------------------------------------
# Multi-engine model registry (``multimedia_models`` rows + ASR YAML)
# ---------------------------------------------------------------------------
# Model used when the caller sends no ``model`` (the original FunASR engine).
ASR_DEFAULT_MODEL_ID = "funasr"
ASR_MODEL_ID_MAX_LENGTH = 100
ASR_MODEL_DOMAIN = "audio"
ASR_ENDPOINT_KIND = "asr_transcription"
# ``app/providers/<ASR_YAML_SUBDIR>/<provider>/models/*.yaml``
ASR_YAML_SUBDIR = "asr"
ASR_YAML_MODELS_DIR = "models"
ASR_YAML_SUFFIXES: frozenset[str] = frozenset({".yaml", ".yml"})
# Slots of one SQL row whose ``max_concurrency`` is empty.
ASR_DEFAULT_ENDPOINT_CONCURRENCY = 3
# ``key_id`` of the credential built from ``ASR_FUNASR_BASE_URL``.
ASR_ENV_CREDENTIAL_KEY_ID = "env:ASR_FUNASR_BASE_URL"
ASR_EXTRA_CONFIG_TIMEOUT_KEY = "timeout_seconds"
# Row ``extra_config`` key: companies allowed to use the row of a model whose
# YAML sets ``requires_company_allowlist``.
ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY = "allowed_company_uuids"
ASR_FUNASR_NOT_CONFIGURED_MESSAGE = "ASR_FUNASR_BASE_URL 未配置，无法调用 FunASR 服务"
ASR_MODEL_NOT_FOUND_MESSAGE = "语音识别模型不存在: {model_id}"
ASR_MODEL_NOT_CONFIGURED_MESSAGE = "语音识别模型 {model_id} 未配置可用的服务地址"
ASR_MODEL_TASK_TYPE_UNSUPPORTED_MESSAGE = "模型 {model_id} 不支持 {task_type} 识别"
ASR_MODEL_FORMAT_UNSUPPORTED_MESSAGE = "模型 {model_id} 不支持 {suffix} 格式"
ASR_MODEL_FILE_TOO_LARGE_MESSAGE = "音频超过模型 {model_id} 的 {limit}MB 限制"
ASR_MODEL_DURATION_TOO_LONG_MESSAGE = "音频时长超过模型 {model_id} 的 {limit} 秒限制"
ASR_ENDPOINT_NOT_FOUND_MESSAGE = "asr model endpoint uuid not found: {uuid}"
# ``POST /v1/asr/model_endpoints`` field checks (400 VALIDATION_ERROR).
ASR_ENDPOINT_STATUSES: frozenset[str] = frozenset({"active", "inactive"})
ASR_ENDPOINT_DOMAIN_INVALID_MESSAGE = "domain 只能是 audio"
ASR_ENDPOINT_KIND_INVALID_MESSAGE = "endpoint_kind 只能是 asr_transcription"
ASR_ENDPOINT_STATUS_INVALID_MESSAGE = "status 只能是 active 或 inactive"
ASR_ENDPOINT_PROVIDER_INVALID_MESSAGE = "provider {provider} 不是语音识别 provider"
ASR_ENDPOINT_ALLOWLIST_UNSUPPORTED_MESSAGE = (
    "模型 {model_id} 不支持 extra_config.allowed_company_uuids"
)
ASR_ENDPOINT_ALLOWLIST_INVALID_MESSAGE = (
    "extra_config.allowed_company_uuids 必须是公司 UUID 字符串列表"
)
ASR_ENDPOINT_MODEL_UNDECLARED_MESSAGE = (
    "YAML 中没有声明该模型：model_id={model_id}，provider={provider}，"
    "provider_model_name={provider_model_name}"
)
ASR_BYTES_PER_MB = 1024 * 1024

# ---------------------------------------------------------------------------
# Upstream FunASR service (synchronous ``funasr_api.py``) wire contract
# ---------------------------------------------------------------------------
FUNASR_PROVIDER_NAME = "funasr"
FUNASR_UPSTREAM_IS_RUNNING_PATH = "/is_running"
FUNASR_UPSTREAM_TEXT_PATH = "/asr/text"
FUNASR_UPSTREAM_TEXT_SPK_PATH = "/asr/text-spk"
FUNASR_UPSTREAM_TEXT_SPK_TIME_PATH = "/asr/text-spk-time"
FUNASR_UPSTREAM_AUDIO_FIELD = "audio_file"
FUNASR_UPSTREAM_AUDIO_CONTENT_TYPE = "application/octet-stream"
FUNASR_STATUS_TIMEOUT_SECONDS = 10.0
FUNASR_DEFAULT_TIMEOUT_SECONDS = 1800.0
# Connect phase only; reading the recognition result keeps the full timeout,
# so an unreachable upstream fails fast instead of holding a worker.
FUNASR_CONNECT_TIMEOUT_SECONDS = 10.0
# ``text-spk-time``: the upstream divides a sentence's milliseconds by 1000
# only when its end is above this value, so a sentence ending within the first
# second comes back with its milliseconds printed as seconds.
# The response parser converts those back.
FUNASR_MISSCALED_TIME_MAX_MS = 1000

# ---------------------------------------------------------------------------
# Sentence times returned to callers (``start_ms`` / ``start_s``)
# ---------------------------------------------------------------------------
ASR_MS_PER_SECOND = 1000
# Decimals of ``start_s`` / ``end_s`` (whole milliseconds).
ASR_SECONDS_DECIMALS = 3
# Part of the reuse key: bump when a provider parser starts filling new result
# fields, so results stored without them are not handed to new submissions.
# 2: sentences carry ``start_ms`` / ``end_ms``.
ASR_RESULT_SCHEMA_VERSION = 2

# ---------------------------------------------------------------------------
# Shared upstream HTTP handling of the ASR adapters
# ---------------------------------------------------------------------------
# Besides every 5xx; a recognition that failed with one of these moves on to
# the next row of the same model (401 / 403 included).
ASR_RETRYABLE_HTTP_STATUSES: frozenset[int] = frozenset({401, 403, 408, 429})
# Subset retried on the same row first: the upstream did not process the
# request. Connect failures / timeouts are retried the same way.
ASR_TRANSIENT_HTTP_STATUSES: frozenset[int] = frozenset({429, 502, 503})
# Calls of one row per task for a transient failure (first call included).
ASR_SAME_ROW_ATTEMPTS = 3
# Pause after the 1st / 2nd transient failure of a row.
ASR_SAME_ROW_RETRY_BACKOFF_SECONDS: tuple[float, ...] = (1.0, 2.0)
ASR_UPSTREAM_DETAIL_MAX_CHARS = 500
# Connect phase of a recognition call; reading keeps the model's full timeout.
ASR_UPSTREAM_CONNECT_TIMEOUT_SECONDS = 10.0

# ---------------------------------------------------------------------------
# OpenAI-compatible ``/audio/transcriptions`` (vLLM Qwen3-ASR / Whisper, 智谱)
# ---------------------------------------------------------------------------
OPENAI_ASR_TRANSCRIPTIONS_PATH = "/audio/transcriptions"
OPENAI_ASR_FILE_FIELD = "file"
OPENAI_ASR_MODEL_FIELD = "model"
OPENAI_ASR_DEFAULT_CONTENT_TYPE = "application/octet-stream"
OPENAI_ASR_TIMEOUT_MESSAGE = "语音识别模型 {model_id} 调用超时"
OPENAI_ASR_CONNECTION_MESSAGE = "语音识别模型 {model_id} 连接失败"
OPENAI_ASR_CALL_FAILED_MESSAGE = "语音识别模型 {model_id} 调用失败"
OPENAI_ASR_HTTP_ERROR_MESSAGE = "语音识别模型 {model_id} 返回 HTTP {status_code}"
OPENAI_ASR_MALFORMED_MESSAGE = "语音识别模型 {model_id} 返回格式异常"
OPENAI_ASR_BALANCE_EXHAUSTED_MESSAGE = "语音识别模型 {model_id} 余额不足，无法使用"
# 智谱 ``error.code`` of an account without balance (sent with HTTP 429): the
# task fails at once, without same-row retry or another row.
ZAI_ASR_BALANCE_EXHAUSTED_CODES: frozenset[str] = frozenset({"1113"})

# ---------------------------------------------------------------------------
# Recognition form defaults (identical to the original service)
# ---------------------------------------------------------------------------
ASR_DEFAULT_LANGUAGE = "zn"
ASR_DEFAULT_BATCH_SIZE_S = 60
ASR_DEFAULT_MERGE_LENGTH_S = 15
ASR_DEFAULT_MERGE_VAD = True
ASR_DEFAULT_USE_ITN = True
# Accepted ranges of the form fields (out of range -> 400 VALIDATION_ERROR).
ASR_BATCH_SIZE_S_MIN = 1
ASR_BATCH_SIZE_S_MAX = 300
ASR_MERGE_LENGTH_S_MIN = 1
ASR_MERGE_LENGTH_S_MAX = 30
ASR_LANGUAGE_MAX_LENGTH = 32

# ---------------------------------------------------------------------------
# Audio input
# ---------------------------------------------------------------------------
ASR_DEFAULT_UPLOAD_DIR = "tmp/asr_upload"
ASR_MAX_AUDIO_SIZE_BYTES = 200 * 1024 * 1024
ASR_AUDIO_TOO_LARGE_MESSAGE = "音频超过 200MB 限制"
# Allowance for multipart boundaries and the small form fields when a
# declared ``Content-Length`` is checked before the body is parsed.
ASR_UPLOAD_FORM_OVERHEAD_BYTES = 1024 * 1024
ASR_AUDIO_CHUNK_SIZE_BYTES = 1024 * 1024
# Per network operation (connect / each read) of an ``audio_url`` download.
ASR_AUDIO_DOWNLOAD_TIMEOUT_SECONDS = 30.0
# The whole download: every redirect hop plus the body.
ASR_AUDIO_DOWNLOAD_TOTAL_TIMEOUT_SECONDS = 300.0
ASR_AUDIO_URL_MAX_LENGTH = 2048
# ``audio_url`` guard: every hop must be http(s) on a public address and is
# checked again after each redirect.
ASR_AUDIO_URL_SCHEMES: frozenset[str] = frozenset({"http", "https"})
ASR_AUDIO_DOWNLOAD_MAX_REDIRECTS = 5
# Response media types a download accepts besides ``audio/*``; a response
# without ``Content-Type`` is accepted too (the file header decides).
# ``application/ogg`` is the registered Ogg type; ``binary/octet-stream`` is
# what S3 stores for an object uploaded without a type.
ASR_AUDIO_DOWNLOAD_MEDIA_PREFIX = "audio/"
ASR_AUDIO_DOWNLOAD_EXTRA_MEDIA_TYPES: frozenset[str] = frozenset(
    {"video/mp4", "application/octet-stream", "application/ogg", "binary/octet-stream"}
)
# Fixed caller-visible texts: no exception detail or address is echoed.
ASR_AUDIO_URL_BLOCKED_MESSAGE = "音频 URL 不可用：仅支持公网 http/https 地址"
ASR_AUDIO_DOWNLOAD_FAILED_MESSAGE = "下载音频失败"
ASR_AUDIO_DOWNLOAD_TIMEOUT_MESSAGE = "下载音频超时"
ASR_AUDIO_TOO_MANY_REDIRECTS_MESSAGE = "下载音频失败：重定向次数过多"
ASR_AUDIO_CONTENT_TYPE_REJECTED_MESSAGE = "音频 URL 返回的不是音频内容"
ASR_AUDIO_CONTENT_UNRECOGNIZED_MESSAGE = "无法识别音频内容，仅支持以下音频格式: {allowed}"
ASR_DEFAULT_AUDIO_SUFFIX = ".wav"
ASR_ALLOWED_AUDIO_SUFFIXES: frozenset[str] = frozenset(
    {".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus"}
)
ASR_CONTENT_TYPE_SUFFIXES: dict[str, str] = {
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/flac": ".flac",
    "audio/aac": ".aac",
    "audio/mp4": ".m4a",
    "audio/ogg": ".ogg",
    "audio/opus": ".opus",
}
ASR_UPLOAD_FILE_PREFIX = "asr"
# A saved audio file is deleted when its task ends; ``asr_*`` files untouched
# for this long (crash, interrupted submit) are removed by the maintenance
# loop.
ASR_STALE_AUDIO_MAX_AGE_SECONDS = 24 * 60 * 60

# ---------------------------------------------------------------------------
# In-process task queue
# ---------------------------------------------------------------------------
ASR_TASK_ID_PREFIX = "task"
ASR_RANDOM_ID_CHARS = string.ascii_lowercase + string.digits
# Task ids are capabilities (whoever knows one of the company's ids may poll
# it), so the random tail is drawn with ``secrets``: 20 of 36 characters is
# about 103 bits. ``task_<yymmdd>_<HHMMSS>_<20>`` is 40 characters, within
# ``asr_task.task_id VARCHAR(64)``.
ASR_RANDOM_ID_LENGTH = 20
# Task ids / upload file names are regenerated on a clash at most this often.
ASR_ID_MAX_ATTEMPTS = 5
# Slots of the env-configured FunASR (no SQL row), as before multi-engine.
ASR_TASK_MAX_WORKERS = 3
# Shared worker threads of all models; created on demand, so a model's slots
# (not this number) limit its upstream concurrency.
ASR_TASK_MAX_THREADS = 32
ASR_TASK_THREAD_NAME_PREFIX = "asr_worker"
# Tasks of one model that may wait for its slots in one process: the model's
# slots in this process times this; a submit beyond it gets 503.
ASR_TASK_QUEUE_LIMIT_PER_SLOT = 5
ASR_TASK_QUEUE_FULL_MESSAGE = "识别任务排队已满，请稍后重试"
# Finished tasks stay visible to the task APIs this long after their finish
# time; rows themselves are kept.
ASR_TASK_EXPIRE_MINUTES = 30
ASR_TASK_LIST_DEFAULT_LIMIT = 100
ASR_TASK_LIST_MAX_LIMIT = 1000
ASR_TASK_CANCELLED_ERROR = "任务已被取消"
# Stored on a failed task when the error is not gateway-authored text.
ASR_TASK_FAILED_ERROR = "识别任务执行失败"
ASR_TASK_CANCELLED_MESSAGE = "任务已取消"

ASR_TASK_LOGGER = "model_hub.asr_tasks"
# Max error-message length in the per-task timing log line.
ASR_TASK_LOG_ERROR_MAX_CHARS = 200

# ---------------------------------------------------------------------------
# Task persistence (``asr_task`` table, migrations/114_asr_task.sql) and leases
# ---------------------------------------------------------------------------
ASR_TASK_TABLE_NAME = "asr_task"
# Wire values of the not-yet-finished states. Every SQL filter on them uses
# this tuple so it matches the ``ix_asr_task_active`` partial-index predicate.
ASR_TASK_ACTIVE_STATUSES: tuple[str, ...] = ("waiting", "processing")
# A task whose lease is not renewed for this long is reclaimed as failed.
ASR_TASK_LEASE_SECONDS = 90
ASR_TASK_MAINTENANCE_INTERVAL_SECONDS = 30
ASR_TASK_LEASE_RENEW_CHUNK_SIZE = 500
# While this process has queued tasks, their rows are checked (lease renew)
# this often, so a cancel through another process frees the queue place within
# about this long (R24, revised 2026-11-10). Nothing is queried while none is.
ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS = 1.0
# A task whose audio, model, route and options equal those of a task of the
# same company completed within this many hours takes that result instead of
# calling the upstream (migration 116).
ASR_TASK_REUSE_WINDOW_HOURS = 24
# ``/is_running`` answers this ``status`` without calling FunASR while any
# gateway process has a ``funasr`` task in ``processing``.
ASR_SERVICE_BUSY_STATUS = "busy"
ASR_TASK_FINISH_WRITE_ATTEMPTS = 3
# Pause after the 1st / 2nd failed terminal write.
ASR_TASK_FINISH_WRITE_BACKOFF_SECONDS: tuple[float, ...] = (1.0, 2.0)
# Same width as ``asr_task.error_message``.
ASR_TASK_ERROR_MESSAGE_MAX_CHARS = 2000
# Stored on tasks failed by a shutdown or an expired lease.
ASR_TASK_INTERRUPTED_ERROR = "识别任务已中断，请重新提交"
ASR_WORKER_ID_RANDOM_LENGTH = 4

# ---------------------------------------------------------------------------
# Usage and list price of completed tasks (migrations/117_asr_task_usage.sql)
# ---------------------------------------------------------------------------
# Billable seconds are the gateway's own reading of the saved audio file
# (tinytag); upstream answers carry no length every engine reports alike.
ASR_AUDIO_SECONDS_SOURCE_GATEWAY_PROBE = "gateway_probe"
# While the bound rule's charge switch is off (the default) the list price is
# computed and stored, the charged amount is 0 and nothing is deducted
# (``waived`` in the snapshot, reason ``asr_free_period``).
ASR_PRICING_WAIVED_REASON = "asr_free_period"
# Pricing ``extra_config`` key of the per-rule charge switch (migration 124):
# only JSON ``true`` charges the
# list price; a missing key, ``false``, ``"true"`` or ``1`` keeps the task free.
ASR_PRICING_CHARGE_ENABLED_KEY = "charge_enabled"
# ``per_second`` rules are priced by the hour: the hourly
# price is ``price_per_second x 3600`` rounded to 2 places, and the amount is
# ``seconds x hourly price / 3600`` rounded once, so one hour of a rule
# storing 0.00010833 per second is exactly 0.39.
ASR_SECONDS_PER_HOUR = "3600"
ASR_PRICE_PER_HOUR_QUANTUM = "0.01"
# Amounts are rounded to ``NUMERIC(20, 8)`` (asr_task / multimedia_usage).
ASR_AMOUNT_QUANTUM = "0.00000001"
# Seconds are priced as stored: ``asr_task.audio_seconds NUMERIC(12, 3)``.
ASR_AUDIO_SECONDS_QUANTUM = "0.001"
# ``multimedia_usage`` row of a completed task: uuid5(NAMESPACE_URL, key + task_id).
ASR_USAGE_EVENT_KEY_PREFIX = "model-hub:asr_usage:"
ASR_USAGE_CALL_STATUS = "success"

__all__ = [
    "ASR_ALLOWED_AUDIO_SUFFIXES",
    "ASR_AMOUNT_QUANTUM",
    "ASR_AUDIO_CHUNK_SIZE_BYTES",
    "ASR_AUDIO_CONTENT_TYPE_REJECTED_MESSAGE",
    "ASR_AUDIO_CONTENT_UNRECOGNIZED_MESSAGE",
    "ASR_AUDIO_DOWNLOAD_EXTRA_MEDIA_TYPES",
    "ASR_AUDIO_DOWNLOAD_FAILED_MESSAGE",
    "ASR_AUDIO_DOWNLOAD_MAX_REDIRECTS",
    "ASR_AUDIO_DOWNLOAD_MEDIA_PREFIX",
    "ASR_AUDIO_DOWNLOAD_TIMEOUT_MESSAGE",
    "ASR_AUDIO_DOWNLOAD_TIMEOUT_SECONDS",
    "ASR_AUDIO_DOWNLOAD_TOTAL_TIMEOUT_SECONDS",
    "ASR_AUDIO_SECONDS_QUANTUM",
    "ASR_AUDIO_SECONDS_SOURCE_GATEWAY_PROBE",
    "ASR_AUDIO_TOO_LARGE_MESSAGE",
    "ASR_AUDIO_TOO_MANY_REDIRECTS_MESSAGE",
    "ASR_AUDIO_URL_BLOCKED_MESSAGE",
    "ASR_AUDIO_URL_MAX_LENGTH",
    "ASR_AUDIO_URL_SCHEMES",
    "ASR_BATCH_SIZE_S_MAX",
    "ASR_BATCH_SIZE_S_MIN",
    "ASR_BYTES_PER_MB",
    "ASR_CONTENT_TYPE_SUFFIXES",
    "ASR_DEFAULT_AUDIO_SUFFIX",
    "ASR_DEFAULT_BATCH_SIZE_S",
    "ASR_DEFAULT_ENDPOINT_CONCURRENCY",
    "ASR_DEFAULT_LANGUAGE",
    "ASR_DEFAULT_MERGE_LENGTH_S",
    "ASR_DEFAULT_MERGE_VAD",
    "ASR_DEFAULT_MODEL_ID",
    "ASR_DEFAULT_UPLOAD_DIR",
    "ASR_DEFAULT_USE_ITN",
    "ASR_ENDPOINT_ALLOWLIST_INVALID_MESSAGE",
    "ASR_ENDPOINT_ALLOWLIST_UNSUPPORTED_MESSAGE",
    "ASR_ENDPOINT_DOMAIN_INVALID_MESSAGE",
    "ASR_ENDPOINT_KIND",
    "ASR_ENDPOINT_KIND_INVALID_MESSAGE",
    "ASR_ENDPOINT_MODEL_UNDECLARED_MESSAGE",
    "ASR_ENDPOINT_NOT_FOUND_MESSAGE",
    "ASR_ENDPOINT_PROVIDER_INVALID_MESSAGE",
    "ASR_ENDPOINT_STATUSES",
    "ASR_ENDPOINT_STATUS_INVALID_MESSAGE",
    "ASR_ENV_CREDENTIAL_KEY_ID",
    "ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY",
    "ASR_EXTRA_CONFIG_TIMEOUT_KEY",
    "ASR_FUNASR_NOT_CONFIGURED_MESSAGE",
    "ASR_ID_MAX_ATTEMPTS",
    "ASR_IS_RUNNING_ROUTE",
    "ASR_LANGUAGE_MAX_LENGTH",
    "ASR_MAX_AUDIO_SIZE_BYTES",
    "ASR_MERGE_LENGTH_S_MAX",
    "ASR_MERGE_LENGTH_S_MIN",
    "ASR_MODELS_ROUTE",
    "ASR_MODEL_DOMAIN",
    "ASR_MODEL_DURATION_TOO_LONG_MESSAGE",
    "ASR_MODEL_ENDPOINTS_ROUTE",
    "ASR_MODEL_FILE_TOO_LARGE_MESSAGE",
    "ASR_MODEL_FORMAT_UNSUPPORTED_MESSAGE",
    "ASR_MODEL_ID_MAX_LENGTH",
    "ASR_MODEL_NOT_CONFIGURED_MESSAGE",
    "ASR_MODEL_NOT_FOUND_MESSAGE",
    "ASR_MODEL_TASK_TYPE_UNSUPPORTED_MESSAGE",
    "ASR_PRICE_PER_HOUR_QUANTUM",
    "ASR_PRICING_CHARGE_ENABLED_KEY",
    "ASR_PRICING_WAIVED_REASON",
    "ASR_PROVIDER_MODELS_ROUTE",
    "ASR_RANDOM_ID_CHARS",
    "ASR_RANDOM_ID_LENGTH",
    "ASR_RETRYABLE_HTTP_STATUSES",
    "ASR_SAME_ROW_ATTEMPTS",
    "ASR_SAME_ROW_RETRY_BACKOFF_SECONDS",
    "ASR_SECONDS_PER_HOUR",
    "ASR_SERVICE_BUSY_STATUS",
    "ASR_STALE_AUDIO_MAX_AGE_SECONDS",
    "ASR_TASK_ACTIVE_STATUSES",
    "ASR_TASK_CANCELLED_ERROR",
    "ASR_TASK_CANCELLED_MESSAGE",
    "ASR_TASK_CANCEL_ROUTE",
    "ASR_TASK_DETAIL_ROUTE",
    "ASR_TASK_ERROR_MESSAGE_MAX_CHARS",
    "ASR_TASK_EXPIRE_MINUTES",
    "ASR_TASK_FAILED_ERROR",
    "ASR_TASK_FINISH_WRITE_ATTEMPTS",
    "ASR_TASK_FINISH_WRITE_BACKOFF_SECONDS",
    "ASR_TASK_ID_PREFIX",
    "ASR_TASK_INTERRUPTED_ERROR",
    "ASR_TASK_LEASE_RENEW_CHUNK_SIZE",
    "ASR_TASK_LEASE_SECONDS",
    "ASR_TASK_LIST_DEFAULT_LIMIT",
    "ASR_TASK_LIST_MAX_LIMIT",
    "ASR_TASK_LIST_ROUTE",
    "ASR_TASK_LOGGER",
    "ASR_TASK_LOG_ERROR_MAX_CHARS",
    "ASR_TASK_MAINTENANCE_INTERVAL_SECONDS",
    "ASR_TASK_MAX_THREADS",
    "ASR_TASK_MAX_WORKERS",
    "ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS",
    "ASR_TASK_QUEUE_FULL_MESSAGE",
    "ASR_TASK_QUEUE_LIMIT_PER_SLOT",
    "ASR_TASK_REUSE_WINDOW_HOURS",
    "ASR_TASK_TABLE_NAME",
    "ASR_TASK_THREAD_NAME_PREFIX",
    "ASR_TEXT_ROUTE",
    "ASR_TEXT_SPK_ROUTE",
    "ASR_TEXT_SPK_TIME_ROUTE",
    "ASR_TRANSIENT_HTTP_STATUSES",
    "ASR_UPLOAD_FILE_PREFIX",
    "ASR_UPLOAD_FORM_OVERHEAD_BYTES",
    "ASR_UPSTREAM_CONNECT_TIMEOUT_SECONDS",
    "ASR_UPSTREAM_DETAIL_MAX_CHARS",
    "ASR_USAGE_CALL_STATUS",
    "ASR_USAGE_EVENT_KEY_PREFIX",
    "ASR_WORKER_ID_RANDOM_LENGTH",
    "ASR_YAML_MODELS_DIR",
    "ASR_YAML_SUBDIR",
    "ASR_YAML_SUFFIXES",
    "FUNASR_CONNECT_TIMEOUT_SECONDS",
    "FUNASR_DEFAULT_TIMEOUT_SECONDS",
    "FUNASR_PROVIDER_NAME",
    "FUNASR_STATUS_TIMEOUT_SECONDS",
    "FUNASR_UPSTREAM_AUDIO_CONTENT_TYPE",
    "FUNASR_UPSTREAM_AUDIO_FIELD",
    "FUNASR_UPSTREAM_IS_RUNNING_PATH",
    "FUNASR_UPSTREAM_TEXT_PATH",
    "FUNASR_UPSTREAM_TEXT_SPK_PATH",
    "FUNASR_UPSTREAM_TEXT_SPK_TIME_PATH",
    "OPENAI_ASR_CALL_FAILED_MESSAGE",
    "OPENAI_ASR_CONNECTION_MESSAGE",
    "OPENAI_ASR_DEFAULT_CONTENT_TYPE",
    "OPENAI_ASR_FILE_FIELD",
    "OPENAI_ASR_HTTP_ERROR_MESSAGE",
    "OPENAI_ASR_MALFORMED_MESSAGE",
    "OPENAI_ASR_MODEL_FIELD",
    "OPENAI_ASR_TIMEOUT_MESSAGE",
    "OPENAI_ASR_TRANSCRIPTIONS_PATH",
]
