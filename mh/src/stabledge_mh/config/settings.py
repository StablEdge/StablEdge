import json
import os
import re
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv
from pydantic import Field, SecretStr, ValidationInfo, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict
from typing_extensions import Annotated

from stabledge_mh.config.asr_constants import (
    ASR_DEFAULT_UPLOAD_DIR,
    FUNASR_DEFAULT_TIMEOUT_SECONDS,
)
from stabledge_mh.config.constants import (
    COMPANY_SCOPE_DEFAULT_AUDIENCE,
    COMPANY_SCOPE_DEFAULT_CLOCK_SKEW_SECONDS,
    COMPANY_SCOPE_DEFAULT_DAB_SERVICE_ID,
    COMPANY_SCOPE_DEFAULT_MAX_TTL_SECONDS,
    DEFAULT_IMAGE_TIMEOUT_SECONDS,
    DEFAULT_MODEL_PRICES_CACHE_MAX_AGE_SECONDS,
    DEFAULT_MODEL_PRICES_RATE_LIMIT_PER_MINUTE,
    DEFAULT_MODEL_PUBLIC_BADGES,
    DEFAULT_PRICING_CURRENCY,
    DEFAULT_PRICING_CURRENCY_MIN_FRACTION_DIGITS,
    IMAGE_JOB_DEFAULT_CANCEL_TTL_SECONDS,
    IMAGE_JOB_DEFAULT_HOT_STATUS_TTL_SECONDS,
    IMAGE_JOB_DEFAULT_IDEMPOTENCY_TTL_SECONDS,
    IMAGE_JOB_DEFAULT_LOCK_TTL_SECONDS,
    IMAGE_JOB_DEFAULT_MAX_ATTEMPTS,
    IMAGE_JOB_DEFAULT_POLL_BLOCK_MS,
    IMAGE_JOB_DEFAULT_PROVIDER_TIMEOUT_SECONDS,
    IMAGE_JOB_DEFAULT_RECLAIM_BATCH,
    IMAGE_JOB_DEFAULT_RECLAIM_MIN_IDLE_MS,
    IMAGE_JOB_DEFAULT_WORKER_CONCURRENCY,
    IMAGE_JOB_REDIS_CONSUMER_GROUP_DEFAULT,
    IMAGE_JOB_REDIS_STREAM_DEFAULT,
    IMAGE_SIZE_ROUTING_DEFAULT_ENABLED,
    MESSAGES_STREAM_PREFIRST_BACKOFF_MS_LIMIT,
    MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_JITTER_RATIO,
    MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_MS,
    MESSAGES_STREAM_PREFIRST_DEFAULT_MAX_RETRIES,
    MESSAGES_STREAM_PREFIRST_MAX_RETRIES_LIMIT,
    MODEL_PUBLIC_BADGE_KEY_PATTERN,
    MODEL_VENDOR_LOGO_URL_HTTP_SCHEME,
    MODEL_VENDOR_LOGO_URL_SCHEME,
    PRICING_CURRENCY_WHITELIST,
    PRICING_MIN_FRACTION_DIGITS_MAX,
    UPSTREAM_CONTEXT_LENGTH_DEFAULT_ERROR_TYPES,
    UPSTREAM_CONTEXT_LENGTH_DEFAULT_MESSAGE_KEYWORDS,
    UPSTREAM_QUOTA_DEFAULT_ERROR_TYPES,
    UPSTREAM_QUOTA_DEFAULT_KEY_COOLDOWN_SECONDS,
    UPSTREAM_QUOTA_DEFAULT_MESSAGE_KEYWORDS,
    VIDEO_TASK_DEFAULT_ACTIVE_SLOT_TTL_SECONDS,
    VIDEO_TASK_DEFAULT_CANCEL_TTL_SECONDS,
    VIDEO_TASK_DEFAULT_CAPACITY_RETRY_DELAY_SECONDS,
    VIDEO_TASK_DEFAULT_HOT_STATUS_TTL_SECONDS,
    VIDEO_TASK_DEFAULT_IDEMPOTENCY_TTL_SECONDS,
    VIDEO_TASK_DEFAULT_LOCK_TTL_SECONDS,
    VIDEO_TASK_DEFAULT_MAX_ATTEMPTS,
    VIDEO_TASK_DEFAULT_POLL_BLOCK_MS,
    VIDEO_TASK_DEFAULT_PROVIDER_TIMEOUT_SECONDS,
    VIDEO_TASK_DEFAULT_RECLAIM_BATCH,
    VIDEO_TASK_DEFAULT_RECLAIM_MIN_IDLE_MS,
    VIDEO_TASK_DEFAULT_WORKER_CONCURRENCY,
    VIDEO_TASK_REDIS_CONSUMER_GROUP_DEFAULT,
    VIDEO_TASK_REDIS_STREAM_DEFAULT,
    VOLCENGINE_IMAGE_DEFAULT_BASE_URL,
)
from stabledge_mh.config.distribution import (
    DEFAULT_DISTRIBUTION,
    DISTRIBUTION_ENV_NAME,
    env_requests_me,
    normalize_distribution,
)
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException

# Default inline catalog is empty: production providers (azure_openai /
# vertex_ai / volcengine / ...) are yaml-driven (see
# ``app/providers/image/<provider>/models/<slug>.yaml``) and SQL-overlaid.
# The inline catalog is reserved for ad-hoc deployments that need to
# register a model without touching code or the multimedia_models table;
# operators populate it via the ``IMAGE_MODELS_INLINE`` env JSON.
DEFAULT_IMAGE_MODELS_INLINE: dict[str, dict[str, Any]] = {}


class Settings(BaseSettings):
    """
    Environment-backed settings for the gateway process.

    :ivar app_name: logical application name for logging.
    :ivar env: deployment environment name (selects ``.env.{env}`` when present).
    :ivar log_level: default Python log level string.
    :ivar database_url: async SQLAlchemy URL (asyncpg driver required).
    :ivar image_models_inline: inline image-model catalog. Replaces
        the ``model_config`` PG table for image capability until the SQL
        convergence. Loaded from ``IMAGE_MODELS_INLINE`` (JSON string) or the
        in-code default.
    :ivar volcengine_image_api_key: primary key for volcengine image
        endpoints; comma-separated values are split into multiple keys for
        priority-based failover.
    :ivar volcengine_image_base_url: HTTP origin for volcengine image calls.
    :ivar image_mock_enabled: dev switch; when true the mock adapter
        replaces real provider adapters. Production deployments must keep
        this ``false``.
    :ivar image_request_timeout_seconds: per-call timeout when no model-level
        override is set in ``image_models_inline``.
    """

    app_name: str = Field(default="multi-model-gateway", alias="APP_NAME")
    env: str = Field(default="dev", alias="APP_ENV")
    # 发行形态：official（自营，默认）/ community（客户自部署镜像）。
    # 非法值在启动时直接报错，见 app.config.distribution。
    distribution: str = Field(default=DEFAULT_DISTRIBUTION, alias=DISTRIBUTION_ENV_NAME)
    log_level: str = Field(default="INFO", alias="LOG_LEVEL")
    llm_mcp_local_test_url: str = Field(
        default="http://127.0.0.1:8765/mcp", alias="LLM_MCP_LOCAL_TEST_URL"
    )
    llm_mcp_tool_timeout_seconds: int = Field(default=5, alias="LLM_MCP_TOOL_TIMEOUT_SECONDS")
    llm_mcp_max_tool_calls: int = Field(default=5, alias="LLM_MCP_MAX_TOOL_CALLS")
    # Unified ``/v1/messages`` stream: transparent retries when the upstream
    # stream drops (ConnectError / RemoteProtocolError ...) before the first
    # business event reached the caller. ``0`` disables the retry. The count is
    # additionally capped by ``MAX_KEY_ATTEMPTS_PER_REQUEST`` (the stricter
    # bound wins). Same rule for every provider.
    messages_stream_prefirst_max_retries: int = Field(
        default=MESSAGES_STREAM_PREFIRST_DEFAULT_MAX_RETRIES,
        alias="MESSAGES_STREAM_PREFIRST_MAX_RETRIES",
        ge=0,
        le=MESSAGES_STREAM_PREFIRST_MAX_RETRIES_LIMIT,
    )
    # Wait (milliseconds) before each of those retries: the n-th retry waits the
    # n-th value, retries past the end of the list reuse the last value; an
    # empty value means retry immediately. Accepts a comma-separated string
    # (``500,1500``) or a JSON array (``[500, 1500]``); each value must lie in
    # ``[0, MESSAGES_STREAM_PREFIRST_BACKOFF_MS_LIMIT]``. ``NoDecode`` hands the
    # raw env string to the ``mode="before"`` validator below.
    messages_stream_prefirst_backoff_ms: Annotated[tuple[int, ...], NoDecode] = Field(
        default=MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_MS,
        alias="MESSAGES_STREAM_PREFIRST_BACKOFF_MS",
    )
    # Jitter applied to each backoff: the actual wait is
    # ``base * uniform(1 - ratio, 1 + ratio)``; ``0`` waits exactly ``base``.
    messages_stream_prefirst_backoff_jitter_ratio: float = Field(
        default=MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_JITTER_RATIO,
        alias="MESSAGES_STREAM_PREFIRST_BACKOFF_JITTER_RATIO",
        ge=0.0,
        le=1.0,
    )
    # Upstream quota / balance exhaustion detection (generic rules, no vendor
    # names; see ``app/providers/llm/upstream_quota_policy.py``). Both lists
    # accept a comma-separated string or a JSON array; matching is
    # case-insensitive. A keyword entry ``a&b`` matches only when every term
    # occurs in the message. An empty value disables that rule group (HTTP 402
    # always counts as exhausted).
    upstream_quota_error_types: Annotated[tuple[str, ...], NoDecode] = Field(
        default=UPSTREAM_QUOTA_DEFAULT_ERROR_TYPES,
        alias="UPSTREAM_QUOTA_ERROR_TYPES",
    )
    upstream_quota_message_keywords: Annotated[tuple[str, ...], NoDecode] = Field(
        default=UPSTREAM_QUOTA_DEFAULT_MESSAGE_KEYWORDS,
        alias="UPSTREAM_QUOTA_MESSAGE_KEYWORDS",
    )
    # Upstream "input exceeds the context window" detection (generic rules,
    # see ``app/providers/llm/context_length_policy.py``). Same list syntax as
    # ``UPSTREAM_QUOTA_*``; an empty value disables that rule group.
    upstream_context_length_error_types: Annotated[tuple[str, ...], NoDecode] = Field(
        default=UPSTREAM_CONTEXT_LENGTH_DEFAULT_ERROR_TYPES,
        alias="UPSTREAM_CONTEXT_LENGTH_ERROR_TYPES",
    )
    upstream_context_length_message_keywords: Annotated[tuple[str, ...], NoDecode] = Field(
        default=UPSTREAM_CONTEXT_LENGTH_DEFAULT_MESSAGE_KEYWORDS,
        alias="UPSTREAM_CONTEXT_LENGTH_MESSAGE_KEYWORDS",
    )
    # Process-local cool-down of a key whose upstream quota is exhausted: the
    # key moves to the end of the candidate list (never removed) until it
    # expires. ``0`` disables it. Each uvicorn process keeps its own state.
    upstream_quota_key_cooldown_seconds: float = Field(
        default=UPSTREAM_QUOTA_DEFAULT_KEY_COOLDOWN_SECONDS,
        alias="UPSTREAM_QUOTA_KEY_COOLDOWN_SECONDS",
        ge=0.0,
    )
    cors_allow_origin_regex: str = Field(
        default=(
            r"https?://("
            r"localhost|127\.0\.0\.1|0\.0\.0\.0|"
            r"10\.\d{1,3}\.\d{1,3}\.\d{1,3}|"
            r"172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|"
            r"192\.168\.\d{1,3}\.\d{1,3}"
            r")(:\d+)?"
        ),
        alias="CORS_ALLOW_ORIGIN_REGEX",
    )
    database_url: str = Field(
        default="postgresql+asyncpg://postgres:postgres@127.0.0.1:5432/model_hub",
        alias="DATABASE_URL",
    )
    database_pool_size: int = Field(default=20, alias="DATABASE_POOL_SIZE")
    database_max_overflow: int = Field(default=40, alias="DATABASE_MAX_OVERFLOW")
    database_pool_timeout_seconds: int = Field(default=30, alias="DATABASE_POOL_TIMEOUT_SECONDS")
    database_pool_recycle_seconds: int = Field(default=1800, alias="DATABASE_POOL_RECYCLE_SECONDS")
    oss_endpoint: str | None = Field(default=None, alias="OSS_ENDPOINT")
    oss_bucket: str | None = Field(default=None, alias="OSS_BUCKET")
    oss_access_key_id: str | None = Field(default=None, alias="OSS_ACCESS_KEY_ID")
    oss_access_key_secret: str | None = Field(default=None, alias="OSS_ACCESS_KEY_SECRET")
    oss_public_base_url: str | None = Field(default=None, alias="OSS_PUBLIC_BASE_URL")
    oss_object_prefix: str = Field(default="gateway-uploads", alias="OSS_OBJECT_PREFIX")
    # OSS multi-bucket + failover YAML location. ``None`` means "use the
    # repo-root default ``config/oss_buckets.yaml``" (resolved by
    # ``app.services.oss_yaml_signature.oss_buckets_yaml_path``).
    # ConfigMap-mounted deployments override this to point at the mount
    # path (e.g. ``/etc/model-hub/oss_buckets.yaml``); the YAML signature
    # cache then detects mtime changes on the mounted file and triggers
    # hot reload without a pod restart. Changing this env var ITSELF
    # still requires a pod restart -- only changes to the file CONTENT
    # participate in hot reload.
    oss_buckets_config_path: str | None = Field(default=None, alias="OSS_BUCKETS_CONFIG_PATH")

    image_models_inline: dict[str, dict[str, Any]] = Field(
        default_factory=lambda: dict(DEFAULT_IMAGE_MODELS_INLINE),
        alias="IMAGE_MODELS_INLINE",
    )
    volcengine_image_api_key: str | None = Field(default=None, alias="VOLCENGINE_IMAGE_API_KEY")
    volcengine_image_base_url: str = Field(
        default=VOLCENGINE_IMAGE_DEFAULT_BASE_URL,
        alias="VOLCENGINE_IMAGE_BASE_URL",
    )
    # Azure OpenAI image domain.
    # ``azure_openai_image_credential_file`` points at the 4-line
    # credential file (azure_openai_backend transitional format); when
    # present the LocalFileImageCredentialLoader takes precedence over
    # the bare ``AZURE_OPENAI_IMAGE_API_KEY`` env var. The SQL
    # convergence will deprecate both transitional shapes.
    azure_openai_image_credential_file: str | None = Field(
        default=None, alias="AZURE_OPENAI_IMAGE_CREDENTIAL_FILE"
    )
    azure_openai_image_api_key: str | None = Field(default=None, alias="AZURE_OPENAI_IMAGE_API_KEY")
    azure_openai_image_auth_mode: Literal["api-key", "bearer"] = Field(
        default="api-key",
        alias="AZURE_OPENAI_IMAGE_AUTH_MODE",
    )
    azure_openai_image_default_api_version: str = Field(
        default="2025-04-01-preview",
        alias="AZURE_OPENAI_IMAGE_DEFAULT_API_VERSION",
    )
    azure_openai_image_request_timeout_seconds: int = Field(
        default=DEFAULT_IMAGE_TIMEOUT_SECONDS,
        alias="AZURE_OPENAI_IMAGE_REQUEST_TIMEOUT_SECONDS",
    )
    # Vertex AI image domain.
    # Two credential modes are supported:
    #
    #   1. API-key mode: ``VERTEX_AI_IMAGE_API_KEY`` (single key or
    #      comma-separated list) selects a Gemini image preview key
    #      directly; ``vertex_ai_project_id`` / ``vertex_ai_location``
    #      are ignored.
    #   2. Project + ADC mode: ``VERTEX_AI_PROJECT_ID`` plus
    #      ``VERTEX_AI_LOCATION`` plus ``GOOGLE_APPLICATION_CREDENTIALS``
    #      (service account JSON path). Selected when
    #      ``vertex_ai_image_api_key`` is empty and project_id is set.
    #
    # The SQL convergence will deprecate both transitional shapes in
    # favour of the ``provider_api_key`` table.
    vertex_ai_image_api_key: str | None = Field(default=None, alias="VERTEX_AI_IMAGE_API_KEY")
    vertex_ai_project_id: str | None = Field(default=None, alias="VERTEX_AI_PROJECT_ID")
    vertex_ai_location: str = Field(default="global", alias="VERTEX_AI_LOCATION")
    google_application_credentials: str | None = Field(
        default=None, alias="GOOGLE_APPLICATION_CREDENTIALS"
    )
    vertex_ai_image_request_timeout_seconds: int = Field(
        default=DEFAULT_IMAGE_TIMEOUT_SECONDS,
        alias="VERTEX_AI_IMAGE_REQUEST_TIMEOUT_SECONDS",
    )
    # Extra hostnames the reference-image SSRF guard treats as
    # pre-vetted in addition to the hub's own ``oss_buckets.yaml``
    # ``public_base_url`` hosts. The guard's strict default rejects
    # any host whose DNS resolves into ``is_private`` / ``is_reserved``
    # IP space, which trips on Alibaba Cloud's VPC PrivateZone
    # optimisation (e.g. ``*.oss-cn-*.aliyuncs.com`` rewritten to
    # ``198.18.0.0/15``). Upstream services that upload reference
    # images to their own OSS bucket register that bucket's
    # public hostname here so the hub recognises the URL as
    # operator-vetted without widening the SSRF policy globally.
    #
    # The value accepts either a comma-separated string (e.g.
    # ``uploads.example.com,foo.example.com``) or
    # a JSON array; both forms are normalised to a deduplicated
    # lower-case tuple by ``_parse_image_reference_extra_trusted_hosts``.
    # Literal IPs and entries containing ``/`` are rejected to keep
    # the contract a pure hostname allow-list -- the SSRF guard's
    # literal-IP path stays strict regardless of this setting.
    # ``NoDecode`` skips pydantic-settings' default JSON decoding for
    # complex types so the env value reaches the ``mode="before"``
    # validator as a raw string (the field also accepts JSON arrays;
    # the validator parses both forms).
    image_reference_extra_trusted_hosts: Annotated[tuple[str, ...], NoDecode] = Field(
        default_factory=tuple,
        alias="IMAGE_REFERENCE_EXTRA_TRUSTED_HOSTS",
    )
    image_mock_enabled: bool = Field(default=False, alias="IMAGE_MOCK_ENABLED")
    # Per-call image provider timeout fallback (seconds) used when the SQL
    # model row has no ``extra_config.timeout_seconds``. 0.4.5 default 900
    # (``DEFAULT_IMAGE_TIMEOUT_SECONDS``); the provider-specific
    # ``*_IMAGE_REQUEST_TIMEOUT_SECONDS`` knobs above share the same
    # default. Applied as both the httpx timeout and the hard per-attempt
    # wall-clock budget; must stay below ``IMAGE_JOB_PROVIDER_TIMEOUT_SECONDS``.
    image_request_timeout_seconds: int = Field(
        default=DEFAULT_IMAGE_TIMEOUT_SECONDS,
        alias="IMAGE_REQUEST_TIMEOUT_SECONDS",
    )
    # Bounded retry budget shared across image providers. Mirrors the
    # default in azure_openai_backend so the migrated Azure adapter
    # keeps its previous behaviour; downstream providers (Vertex /
    # volcengine) reuse the same setting.
    image_provider_max_retries: int = Field(
        default=2,
        alias="IMAGE_PROVIDER_MAX_RETRIES",
    )
    # 0.4.5 global switch for configuration-driven size routing. Rules
    # come only from SQL ``multimedia_models.extra_config.size_routes``;
    # with the switch on and no rule configured nothing is routed.
    image_size_routing_enabled: bool = Field(
        default=IMAGE_SIZE_ROUTING_DEFAULT_ENABLED,
        alias="IMAGE_SIZE_ROUTING_ENABLED",
    )
    # OSS persist toggle. When true, image generation results are
    # uploaded to OSS and a record is written to the image generation
    # record repository. When false, the application service skips both
    # steps and returns the raw adapter response. Default true keeps the
    # production path enabled; CI / dev disables to skip OSS dependency.
    image_oss_persist_enabled: bool = Field(
        default=True,
        alias="IMAGE_OSS_PERSIST_ENABLED",
    )
    # OSS object prefix for image generation outputs. Distinct
    # from ``oss_object_prefix`` (which serves the /v1/files upload
    # path) so the two flows can have independent retention / ACL
    # policies in OSS.
    image_oss_object_prefix: str = Field(
        default="image-generations",
        alias="IMAGE_OSS_OBJECT_PREFIX",
    )
    video_oss_persist_enabled: bool = Field(
        default=True,
        alias="VIDEO_OSS_PERSIST_ENABLED",
    )
    video_oss_object_prefix: str = Field(
        default="video-generations",
        alias="VIDEO_OSS_OBJECT_PREFIX",
    )
    video_oss_signed_url_expires_seconds: int = Field(
        default=86400,
        alias="VIDEO_OSS_SIGNED_URL_EXPIRES_SECONDS",
    )
    video_seedance_webhook_token: str | None = Field(
        default=None,
        alias="VIDEO_SEEDANCE_WEBHOOK_TOKEN",
    )
    video_seedance_webhook_signature_secret: str | None = Field(
        default=None,
        alias="VIDEO_SEEDANCE_WEBHOOK_SIGNATURE_SECRET",
    )
    kling_api_key: str | None = Field(default=None, alias="KLING_API_KEY")
    kling_base_url: str = Field(
        default="https://api-beijing.klingai.com",
        alias="KLING_BASE_URL",
    )
    # Veo 3 (Vertex AI) settings. Two auth modes:
    #   1. API-key mode: ``veo3_api_key`` sets ``X-Goog-Api-Key`` header
    #      directly; ``veo3_project_id`` / ``veo3_location`` are required
    #      for URL construction.
    #   2. ADC mode: ``GOOGLE_APPLICATION_CREDENTIALS`` plus
    #      ``veo3_project_id`` / ``veo3_location``.
    # ``veo3_gcs_bucket`` is required when reference-video input or
    # video output via GCS is used.
    veo3_api_key: str | None = Field(default=None, alias="VEO3_API_KEY")
    veo3_project_id: str = Field(default="", alias="VEO3_PROJECT_ID")
    veo3_location: str = Field(default="us-central1", alias="VEO3_LOCATION")
    veo3_gcs_bucket: str = Field(default="", alias="VEO3_GCS_BUCKET")
    video_task_redis_url: str | None = Field(default=None, alias="VIDEO_TASK_REDIS_URL")
    video_task_queue_backend: Literal["memory", "redis"] = Field(
        default="memory",
        alias="VIDEO_TASK_QUEUE_BACKEND",
    )
    video_task_stream: str = Field(
        default=VIDEO_TASK_REDIS_STREAM_DEFAULT,
        alias="VIDEO_TASK_STREAM",
    )
    video_task_consumer_group: str = Field(
        default=VIDEO_TASK_REDIS_CONSUMER_GROUP_DEFAULT,
        alias="VIDEO_TASK_CONSUMER_GROUP",
    )
    video_task_worker_concurrency: int = Field(
        default=VIDEO_TASK_DEFAULT_WORKER_CONCURRENCY,
        alias="VIDEO_TASK_WORKER_CONCURRENCY",
    )
    video_task_max_attempts: int = Field(
        default=VIDEO_TASK_DEFAULT_MAX_ATTEMPTS,
        alias="VIDEO_TASK_MAX_ATTEMPTS",
    )
    video_task_provider_timeout_seconds: int = Field(
        default=VIDEO_TASK_DEFAULT_PROVIDER_TIMEOUT_SECONDS,
        alias="VIDEO_TASK_PROVIDER_TIMEOUT_SECONDS",
    )
    video_task_lock_ttl_seconds: int = Field(
        default=VIDEO_TASK_DEFAULT_LOCK_TTL_SECONDS,
        alias="VIDEO_TASK_LOCK_TTL_SECONDS",
    )
    video_task_hot_status_ttl_seconds: int = Field(
        default=VIDEO_TASK_DEFAULT_HOT_STATUS_TTL_SECONDS,
        alias="VIDEO_TASK_HOT_STATUS_TTL_SECONDS",
    )
    video_task_cancel_ttl_seconds: int = Field(
        default=VIDEO_TASK_DEFAULT_CANCEL_TTL_SECONDS,
        alias="VIDEO_TASK_CANCEL_TTL_SECONDS",
    )
    video_task_idempotency_ttl_seconds: int = Field(
        default=VIDEO_TASK_DEFAULT_IDEMPOTENCY_TTL_SECONDS,
        alias="VIDEO_TASK_IDEMPOTENCY_TTL_SECONDS",
    )
    video_task_poll_block_ms: int = Field(
        default=VIDEO_TASK_DEFAULT_POLL_BLOCK_MS,
        alias="VIDEO_TASK_POLL_BLOCK_MS",
    )
    video_task_reclaim_min_idle_ms: int = Field(
        default=VIDEO_TASK_DEFAULT_RECLAIM_MIN_IDLE_MS,
        alias="VIDEO_TASK_RECLAIM_MIN_IDLE_MS",
    )
    video_task_reclaim_batch: int = Field(
        default=VIDEO_TASK_DEFAULT_RECLAIM_BATCH,
        alias="VIDEO_TASK_RECLAIM_BATCH",
    )
    video_task_provider_account_tier: Literal["enterprise", "personal"] = Field(
        default="enterprise",
        alias="VIDEO_TASK_PROVIDER_ACCOUNT_TIER",
    )
    video_task_active_slot_ttl_seconds: int = Field(
        default=VIDEO_TASK_DEFAULT_ACTIVE_SLOT_TTL_SECONDS,
        alias="VIDEO_TASK_ACTIVE_SLOT_TTL_SECONDS",
    )
    video_task_capacity_retry_delay_seconds: float = Field(
        default=VIDEO_TASK_DEFAULT_CAPACITY_RETRY_DELAY_SECONDS,
        alias="VIDEO_TASK_CAPACITY_RETRY_DELAY_SECONDS",
    )
    # Thumbnail generation toggle for the OSS persist pipeline.
    # When true (default — the original behaviour) every
    # uploaded image gets a Pillow-downscaled JPEG sibling at
    # ``<thumbnail_prefix>/<trace>/<record>/<idx>.jpg`` and the URL is
    # echoed back via ``record.thumbnail_oss_urls`` / API
    # ``images[].thumbnail_url``.
    #
    # When false, ``ImageOssPersistService`` skips ``build_thumbnail``
    # and the second ``put_object`` call entirely — useful in dev to
    # cut per-image latency (Pillow decode + extra OSS PUT) when
    # callers don't actually consume thumbnails. The response field
    # is preserved by aliasing it to the original image URL so the
    # API/record contract stays stable for callers that always read
    # ``thumbnail_url``.
    image_oss_thumbnail_enabled: bool = Field(
        default=True,
        alias="IMAGE_OSS_THUMBNAIL_ENABLED",
    )
    # image_generation_record persistence backend. ``in_memory``
    # (the default) keeps the process-local repo, useful for dev
    # / CI without Postgres. ``sqlalchemy`` swaps the in-memory repo
    # for ``SqlAlchemyImageGenerationRecordRepository`` against the
    # ``image_generation_record`` table (created by SQL migration
    # ``migrations/007_image_generation_record.sql``). Production should
    # set this to ``sqlalchemy`` once the table is migrated.
    image_record_repository_backend: Literal["in_memory", "sqlalchemy"] = Field(
        default="in_memory",
        alias="IMAGE_RECORD_REPOSITORY_BACKEND",
    )
    # SQL convergence toggles (HUB SQL adapt). Each toggle flips one
    # composition slot of the image domain from the YAML/env/logging
    # default to a SQL-backed implementation, allowing operators to
    # migrate one concern at a time:
    #
    # * ``image_model_registry_backend``: ``yaml`` reads the inline
    #   catalog + provider YAML files. ``sql`` reads the
    #   ``multimedia_models`` PG table; missing model_ids fall back
    #   to the YAML registry so partial cut-overs are safe.
    # * ``image_api_key_backend``: ``sql`` (default) reads
    #   ``multimedia_models`` rows filtered by provider; rows with no
    #   key fall back to the env-var/credential-file selectors via
    #   ``SqlImageApiKeySelector(fallback=EnvBackedImageApiKeySelector)``,
    #   so deployments that still rely on env-only configuration keep
    #   working. ``env`` skips the SQL lookup entirely and is only
    #   useful for unit tests or fully-static deployments where the
    #   ``multimedia_models`` table is intentionally absent.
    # * ``image_usage_billing_backend``: ``logging`` keeps the
    #   structured-log-only repo (``LoggingOnlyImageUsageBillingRepository``).
    #   ``sqlalchemy`` writes one row per call to ``multimedia_usage``
    #   with provider-cost ledger and user-bill snapshots computed by
    #   :class:`ImagePricingCalculator`.
    image_model_registry_backend: Literal["yaml", "sql"] = Field(
        default="yaml",
        alias="IMAGE_MODEL_REGISTRY_BACKEND",
    )
    image_api_key_backend: Literal["env", "sql"] = Field(
        default="sql",
        alias="IMAGE_API_KEY_BACKEND",
    )
    image_usage_billing_backend: Literal["logging", "sqlalchemy"] = Field(
        default="logging",
        alias="IMAGE_USAGE_BILLING_BACKEND",
    )
    # Retired dev SQL config toggle. Kept only so old deployments still
    # parse their environment; the router is never registered.
    dev_sql_config_api_enabled: bool = Field(
        default=False,
        alias="DEV_SQL_CONFIG_API_ENABLED",
    )
    # Redis token bucket: ``redis_url`` selects the Redis-backed
    # rate limiter (``redis://host:port/db`` /
    # ``rediss://host:port/db``). Current production policy requires
    # ``IMAGE_RATE_LIMIT_ENABLED=false`` so model-hub does not apply a
    # local provider bucket; quota control is owned by upstream/provider
    # policy and the gateway layer. Redis remains useful for dev/test
    # or temporary diagnostics when the limiter is explicitly enabled.
    redis_url: str | None = Field(default=None, alias="REDIS_URL")
    # When false, the image application service receives no provider
    # rate limiter and all requests can reach the provider. Production
    # MUST keep this false; use true only for local diagnostics or
    # legacy upstream capability tests that intentionally exercise the
    # hub-local bucket.
    image_rate_limit_enabled: bool = Field(
        default=True,
        alias="IMAGE_RATE_LIMIT_ENABLED",
    )
    # ``image_rate_limit_per_minute_default`` is the per-provider quota
    # used for any provider not explicitly listed in
    # ``image_rate_limit_per_provider``. ``2`` matches the
    # azure_openai_backend production quota and is the conservative
    # default for any newly-onboarded image provider.
    image_rate_limit_per_minute_default: int = Field(
        default=2,
        alias="IMAGE_RATE_LIMIT_PER_MINUTE_DEFAULT",
    )
    # JSON object mapping ``ProviderEnum.value`` → per-minute quota.
    # Example: ``{"azure_openai": 4, "vertex_ai": 6}``. Missing entries
    # fall back to ``image_rate_limit_per_minute_default``. Validation
    # runs at composition time (the rate limiter rejects ``< 1``).
    image_rate_limit_per_provider: dict[str, int] = Field(
        default_factory=dict,
        alias="IMAGE_RATE_LIMIT_PER_PROVIDER",
    )
    # Internal service token guarding ``/v1/pricing`` and other
    # configuration-write endpoints. Callers must supply
    # ``Authorization: Bearer <token>`` or ``X-Model-Hub-Admin-Token``.
    # Production deployments MUST set this; ``app/main.py`` rejects an
    # empty value when ``APP_ENV=prod`` so the management surface never
    # ships with auth disabled.
    model_hub_admin_token: str | None = Field(
        default=None,
        alias="MODEL_HUB_ADMIN_TOKEN",
    )
    llm_configuration_writes_enabled: bool = Field(
        default=False,
        alias="LLM_CONFIGURATION_WRITES_ENABLED",
    )
    llm_configuration_write_actor_allowlist: Annotated[tuple[str, ...], NoDecode] = Field(
        default_factory=tuple,
        alias="LLM_CONFIGURATION_WRITE_ACTOR_ALLOWLIST",
    )
    llm_credential_encryption_key: str | None = Field(
        default=None,
        alias="LLM_CREDENTIAL_ENCRYPTION_KEY",
    )
    # Public price list / website model-plan page (alignment r1, 12-11).
    # Deployment data only -- no vendor names in code.
    # One deployment is denominated in one currency (CNY or USD); it is the
    # default currency of new pricing rows and the top-level ``currency`` of
    # ``GET /v1/llm/model-prices``.
    pricing_default_currency: str = Field(
        default=DEFAULT_PRICING_CURRENCY,
        alias="PRICING_DEFAULT_CURRENCY",
    )
    # Minimum fraction digits per currency for price display: JSON object
    # such as ``{"CNY": 0, "USD": 2}``, merged over the default. Keys must
    # be whitelisted currencies, values integers 0..8; anything else fails
    # startup. Sent to clients as ``*_min_fraction_digits``.
    pricing_currency_min_fraction_digits: Annotated[tuple[tuple[str, int], ...], NoDecode] = Field(
        default=DEFAULT_PRICING_CURRENCY_MIN_FRACTION_DIGITS,
        alias="PRICING_CURRENCY_MIN_FRACTION_DIGITS",
    )
    # Badge whitelist for ``model_catalog.public_badges``: JSON array of
    # ``{"key", "label", "label_en"}``. Writes outside it fail with 422.
    model_public_badges: Annotated[tuple[tuple[str, str, str], ...], NoDecode] = Field(
        default=DEFAULT_MODEL_PUBLIC_BADGES,
        alias="MODEL_PUBLIC_BADGES",
    )
    # Non-production escape hatch: also accept ``http://`` logo URLs and
    # prefixes (a test server whose logo host has no TLS). ``app/main.py``
    # refuses to boot a production-class ``APP_ENV`` with this on.
    # Declared before the prefixes so their validator can read it.
    model_vendor_logo_allow_http: bool = Field(
        default=False,
        alias="MODEL_VENDOR_LOGO_ALLOW_HTTP",
    )
    # Optional https prefix whitelist for ``model_vendor.logo_url``
    # (comma-separated or JSON array). Empty means "https only" so a
    # community deployment needs no extra configuration.
    model_vendor_logo_url_prefixes: Annotated[tuple[str, ...], NoDecode] = Field(
        default_factory=tuple,
        alias="MODEL_VENDOR_LOGO_URL_PREFIXES",
    )
    # Public listing needs ``model_catalog.display_name_en`` (blocker
    # ``display_name_en_missing``). Unset = on for the ``official``
    # distribution, off for the others; see
    # ``public_listing_requires_name_en``.
    model_public_listing_require_name_en: bool | None = Field(
        default=None,
        alias="MODEL_PUBLIC_LISTING_REQUIRE_NAME_EN",
    )
    model_prices_cache_max_age_seconds: int = Field(
        default=DEFAULT_MODEL_PRICES_CACHE_MAX_AGE_SECONDS,
        alias="MODEL_PRICES_CACHE_MAX_AGE_SECONDS",
        ge=0,
    )
    # Per source IP, per process, per minute. ``0`` disables the limit.
    model_prices_rate_limit_per_minute: int = Field(
        default=DEFAULT_MODEL_PRICES_RATE_LIMIT_PER_MINUTE,
        alias="MODEL_PRICES_RATE_LIMIT_PER_MINUTE",
        ge=0,
    )
    company_scope_hmac_secret: SecretStr | None = Field(
        default=None,
        alias="COMPANY_SCOPE_HMAC_SECRET",
    )
    company_scope_hmac_secret_previous: SecretStr | None = Field(
        default=None,
        alias="COMPANY_SCOPE_HMAC_SECRET_PREVIOUS",
    )
    company_scope_auth_mode: Literal["audit_only", "enforce"] = Field(
        default="enforce",
        alias="COMPANY_SCOPE_AUTH_MODE",
    )
    company_scope_audit_legacy_fallback_enabled: bool = Field(
        default=False,
        alias="COMPANY_SCOPE_AUDIT_LEGACY_FALLBACK_ENABLED",
    )
    company_scope_audience: str = Field(
        default=COMPANY_SCOPE_DEFAULT_AUDIENCE,
        alias="COMPANY_SCOPE_AUDIENCE",
    )
    company_scope_dab_service_id: str = Field(
        default=COMPANY_SCOPE_DEFAULT_DAB_SERVICE_ID,
        alias="COMPANY_SCOPE_DAB_SERVICE_ID",
    )
    company_scope_max_ttl_seconds: int = Field(
        default=COMPANY_SCOPE_DEFAULT_MAX_TTL_SECONDS,
        alias="COMPANY_SCOPE_MAX_TTL_SECONDS",
        ge=1,
        le=600,
    )
    company_scope_clock_skew_seconds: int = Field(
        default=COMPANY_SCOPE_DEFAULT_CLOCK_SKEW_SECONDS,
        alias="COMPANY_SCOPE_CLOCK_SKEW_SECONDS",
        ge=0,
        le=120,
    )

    # ------------------------------------------------------------------
    # Async image job surface (long-running generations / edits)
    # ------------------------------------------------------------------
    # Redis connection used by the async image job queue (Redis Streams),
    # the hot status hash, the per-job lock, the cancel flag, and the
    # idempotency key. Deliberately a separate alias from ``REDIS_URL``:
    # the historical ``REDIS_URL`` was tied to the (now-disabled) image
    # rate limiter, and reusing it would silently couple two unrelated
    # subsystems. Real-machine internal testing points at the local
    # Docker Redis (``redis://127.0.0.1:6379/0``); production swaps the
    # value for an external / managed Redis without code changes. When
    # this field is empty the queue / status / lock infrastructure is
    # not constructed and the async job APIs refuse submissions with
    # ``CONFIG_ERROR``.
    image_job_redis_url: str | None = Field(
        default=None,
        alias="IMAGE_JOB_REDIS_URL",
    )
    # Selects the queue backend. Only ``redis`` is implemented today;
    # the field exists so an in-memory / fake backend can be substituted
    # for tests / local diagnostics without touching the composition
    # root.
    image_job_queue_backend: Literal["redis"] = Field(
        default="redis",
        alias="IMAGE_JOB_QUEUE_BACKEND",
    )
    # Stream name used for ``XADD`` / ``XREADGROUP``. Multi-tenant
    # deployments may override this per cluster to keep queues isolated.
    image_job_stream: str = Field(
        default=IMAGE_JOB_REDIS_STREAM_DEFAULT,
        alias="IMAGE_JOB_STREAM",
    )
    # Consumer group name for the worker pool. Workers share the group
    # so each message is delivered to exactly one worker; the group is
    # auto-created on first consume so deployments do not need a
    # manual bootstrap step.
    image_job_consumer_group: str = Field(
        default=IMAGE_JOB_REDIS_CONSUMER_GROUP_DEFAULT,
        alias="IMAGE_JOB_CONSUMER_GROUP",
    )
    # Number of concurrent jobs a single worker process may run.
    # Limited by provider quota and machine resources; not by this
    # service's local rate limiter (which stays disabled in
    # production).
    image_job_worker_concurrency: int = Field(
        default=IMAGE_JOB_DEFAULT_WORKER_CONCURRENCY,
        alias="IMAGE_JOB_WORKER_CONCURRENCY",
    )
    # Maximum number of provider invocations the worker may consume
    # per job. Defaults to 1 because the synchronous service already
    # runs its own credential-failover loop; surfacing async retries
    # would double-count attempts.
    image_job_max_attempts: int = Field(
        default=IMAGE_JOB_DEFAULT_MAX_ATTEMPTS,
        alias="IMAGE_JOB_MAX_ATTEMPTS",
    )
    # Provider call timeout (seconds) the worker applies to one
    # attempt. The hub's existing per-model timeout still applies
    # inside the adapter; this value caps the absolute wall-clock
    # time the worker waits before forcefully marking the attempt
    # ``failed``. 0.4.5 default 1020: must exceed the per-call image
    # timeout (900) and stay below the lock TTL and the reclaim idle
    # window; the worker logs an ERROR at start-up when it does not.
    image_job_provider_timeout_seconds: int = Field(
        default=IMAGE_JOB_DEFAULT_PROVIDER_TIMEOUT_SECONDS,
        alias="IMAGE_JOB_PROVIDER_TIMEOUT_SECONDS",
    )
    # TTL of the per-job lock (seconds). Must comfortably exceed the
    # provider timeout so a worker still holding the lock during a
    # 1020s provider call is not pre-empted by another worker.
    image_job_lock_ttl_seconds: int = Field(
        default=IMAGE_JOB_DEFAULT_LOCK_TTL_SECONDS,
        alias="IMAGE_JOB_LOCK_TTL_SECONDS",
    )
    # TTL of the hot status hash (seconds). Polling APIs read the
    # hash first; on miss / expiry they fall back to PG, which is
    # the source of truth.
    image_job_hot_status_ttl_seconds: int = Field(
        default=IMAGE_JOB_DEFAULT_HOT_STATUS_TTL_SECONDS,
        alias="IMAGE_JOB_HOT_STATUS_TTL_SECONDS",
    )
    # TTL of the cancel flag key (seconds). Garbage-collected after a
    # day so canceled jobs do not accumulate.
    image_job_cancel_ttl_seconds: int = Field(
        default=IMAGE_JOB_DEFAULT_CANCEL_TTL_SECONDS,
        alias="IMAGE_JOB_CANCEL_TTL_SECONDS",
    )
    # TTL of the idempotency key (seconds). Should match the typical
    # client retry horizon; defaults to 24h which exceeds the longest
    # provider timeout by an order of magnitude.
    image_job_idempotency_ttl_seconds: int = Field(
        default=IMAGE_JOB_DEFAULT_IDEMPOTENCY_TTL_SECONDS,
        alias="IMAGE_JOB_IDEMPOTENCY_TTL_SECONDS",
    )
    # Block timeout for ``XREADGROUP`` (milliseconds). Controls how
    # long an idle worker sleeps before checking the queue again; a
    # value smaller than the hot status TTL guarantees workers
    # eventually re-pick up reclaimed messages.
    image_job_poll_block_ms: int = Field(
        default=IMAGE_JOB_DEFAULT_POLL_BLOCK_MS,
        alias="IMAGE_JOB_POLL_BLOCK_MS",
    )
    # Minimum idle time (milliseconds) before a pending message is
    # eligible for reclamation via ``XAUTOCLAIM``. Must exceed the
    # longest legitimate provider call so healthy workers are never
    # pre-empted.
    image_job_reclaim_min_idle_ms: int = Field(
        default=IMAGE_JOB_DEFAULT_RECLAIM_MIN_IDLE_MS,
        alias="IMAGE_JOB_RECLAIM_MIN_IDLE_MS",
    )
    # Maximum number of pending messages the worker reclaims per
    # ``XAUTOCLAIM`` call.
    image_job_reclaim_batch: int = Field(
        default=IMAGE_JOB_DEFAULT_RECLAIM_BATCH,
        alias="IMAGE_JOB_RECLAIM_BATCH",
    )
    # ASR master switch (env ``ASR_ENABLED``), off by default. When False
    # the ``/v1/asr/*`` router is not mounted and the API lifespan skips the
    # ASR model YAML preload, the lease-maintenance / queue-check loops and
    # the ASR shutdown hook. When True ASR behaves exactly as before. Enable
    # it only after migrations 114-116 have been applied.
    asr_enabled: bool = Field(default=False, alias="ASR_ENABLED")
    # ASR domain: model-hub forwards recognition to a self-hosted
    # FunASR service (the synchronous ``funasr_api.py``). Empty base URL
    # means ASR is not configured; submissions fail fast with CONFIG_ERROR.
    asr_funasr_base_url: str = Field(default="", alias="ASR_FUNASR_BASE_URL")
    asr_funasr_timeout_seconds: float = Field(
        default=FUNASR_DEFAULT_TIMEOUT_SECONDS,
        alias="ASR_FUNASR_TIMEOUT_SECONDS",
    )
    # Directory for uploaded / downloaded audio. Each file is deleted when its
    # task ends; leftover ``asr_*`` files older than 24h are removed by the
    # maintenance sweep.
    asr_upload_dir: str = Field(default=ASR_DEFAULT_UPLOAD_DIR, alias="ASR_UPLOAD_DIR")

    model_config = SettingsConfigDict(
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    @field_validator("distribution", mode="before")
    @classmethod
    def _parse_distribution(cls, value: Any) -> str:
        """Reject unknown ``MH_DISTRIBUTION`` values at startup."""
        return normalize_distribution(value)

    @field_validator("image_models_inline", mode="before")
    @classmethod
    def _parse_image_models_inline(cls, value: Any) -> Any:
        """Accept either a ready dict (in-code default / .env JSON-decoded) or
        a raw JSON string from ``IMAGE_MODELS_INLINE`` env variable."""
        if value is None or value == "":
            return dict(DEFAULT_IMAGE_MODELS_INLINE)
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except json.JSONDecodeError as exc:
                raise ValueError("IMAGE_MODELS_INLINE must be a JSON object string") from exc
            if not isinstance(parsed, dict):
                raise ValueError("IMAGE_MODELS_INLINE must decode to a JSON object (dict)")
            return parsed
        return value

    @field_validator("image_reference_extra_trusted_hosts", mode="before")
    @classmethod
    def _parse_image_reference_extra_trusted_hosts(cls, value: Any) -> Any:
        """Accept a comma-separated string or a JSON array env value.

        Both forms are normalised into a deduplicated, lower-case
        ``tuple[str, ...]``. Empty / blank entries are silently dropped
        so operators can leave a trailing comma without breaking
        startup. Anything that does not parse cleanly (literal IPs,
        entries with ``/`` or whitespace, non-strings) raises a
        ``ValueError`` here so a typo is loud at boot rather than
        silently widening the SSRF policy.

        Existing tuple / list inputs are honoured verbatim modulo
        normalisation so unit tests can construct ``Settings`` with a
        ready iterable without going through env parsing.
        """
        env_name = IMAGE_REFERENCE_EXTRA_TRUSTED_HOSTS_ENV
        if value is None or value == "":
            return ()
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return ()
            if text.startswith("["):
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError as exc:
                    raise ValueError(
                        f"{env_name} must be a comma-separated string or JSON array of hostnames"
                    ) from exc
                if not isinstance(parsed, list):
                    raise ValueError(f"{env_name} JSON form must decode to a list of hostnames")
                raw_entries: list[Any] = parsed
            else:
                raw_entries = text.split(_IMAGE_REFERENCE_EXTRA_TRUSTED_HOSTS_SEPARATOR)
        elif isinstance(value, (list, tuple)):
            raw_entries = list(value)
        else:
            raise ValueError(f"{env_name} must be a string or list; got {type(value).__name__}")
        seen: set[str] = set()
        normalised: list[str] = []
        for raw in raw_entries:
            entry = _normalise_trusted_host_entry(raw, env_name=env_name)
            if not entry or entry in seen:
                continue
            seen.add(entry)
            normalised.append(entry)
        return tuple(normalised)

    @field_validator(
        "llm_configuration_write_actor_allowlist",
        mode="before",
    )
    @classmethod
    def _parse_llm_configuration_write_actor_allowlist(cls, value: Any) -> tuple[str, ...]:
        if value is None or value == "":
            return ()
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return ()
            parsed = json.loads(text) if text.startswith("[") else text.split(",")
        elif isinstance(value, (list, tuple)):
            parsed = value
        else:
            raise ValueError(
                "LLM_CONFIGURATION_WRITE_ACTOR_ALLOWLIST must be "
                "a comma-separated string or JSON array"
            )
        if not isinstance(parsed, (list, tuple)):
            raise ValueError("LLM_CONFIGURATION_WRITE_ACTOR_ALLOWLIST must decode to a list")
        actors = tuple(dict.fromkeys(str(item).strip() for item in parsed))
        if any(not actor for actor in actors):
            raise ValueError("LLM_CONFIGURATION_WRITE_ACTOR_ALLOWLIST contains an empty actor")
        return actors

    @field_validator("pricing_default_currency", mode="before")
    @classmethod
    def _parse_pricing_default_currency(cls, value: Any) -> str:
        text = str(value if value is not None else DEFAULT_PRICING_CURRENCY).strip().upper()
        if text not in PRICING_CURRENCY_WHITELIST:
            raise ValueError(
                f"PRICING_DEFAULT_CURRENCY must be one of {list(PRICING_CURRENCY_WHITELIST)}"
            )
        return text

    @field_validator("pricing_currency_min_fraction_digits", mode="before")
    @classmethod
    def _parse_pricing_currency_min_fraction_digits(cls, value: Any) -> tuple[tuple[str, int], ...]:
        """Accept a JSON object ``{currency: digits}`` merged over the default.

        A blank value keeps the default. Unknown currencies, non-integer
        values (``true`` included) and values outside 0..8 are rejected.
        """
        name = "PRICING_CURRENCY_MIN_FRACTION_DIGITS"
        if value is None:
            return DEFAULT_PRICING_CURRENCY_MIN_FRACTION_DIGITS
        raw: Any = value
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return DEFAULT_PRICING_CURRENCY_MIN_FRACTION_DIGITS
            try:
                raw = json.loads(text)
            except json.JSONDecodeError as exc:
                raise ValueError(f"{name} must be a JSON object") from exc
        elif isinstance(raw, (list, tuple)):
            # The already-parsed default shape (tuple of pairs); never from the env string.
            try:
                raw = dict(raw)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"{name} must be a JSON object") from exc
        if not isinstance(raw, dict):
            raise ValueError(f"{name} must be a JSON object")
        merged = dict(DEFAULT_PRICING_CURRENCY_MIN_FRACTION_DIGITS)
        for key, digits in raw.items():
            currency = str(key).strip().upper()
            if currency not in PRICING_CURRENCY_WHITELIST:
                raise ValueError(
                    f"{name} currency must be one of {list(PRICING_CURRENCY_WHITELIST)}: {key!r}"
                )
            if (
                isinstance(digits, bool)
                or not isinstance(digits, int)
                or not 0 <= digits <= PRICING_MIN_FRACTION_DIGITS_MAX
            ):
                raise ValueError(
                    f"{name} value for {currency} must be an integer "
                    f"0..{PRICING_MIN_FRACTION_DIGITS_MAX}: {digits!r}"
                )
            merged[currency] = digits
        return tuple(sorted(merged.items()))

    @field_validator("model_public_badges", mode="before")
    @classmethod
    def _parse_model_public_badges(cls, value: Any) -> tuple[tuple[str, str, str], ...]:
        """Accept a JSON array of ``{key,label,label_en}`` objects (or tuples).

        Keys must match ``MODEL_PUBLIC_BADGE_KEY_PATTERN`` and be unique;
        ``label`` is required, ``label_en`` falls back to ``label``. A
        blank value keeps the default whitelist; ``[]`` disables badges.
        """
        if value is None:
            return DEFAULT_MODEL_PUBLIC_BADGES
        raw: Any = value
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return DEFAULT_MODEL_PUBLIC_BADGES
            try:
                raw = json.loads(text)
            except json.JSONDecodeError as exc:
                raise ValueError("MODEL_PUBLIC_BADGES must be a JSON array") from exc
        if not isinstance(raw, (list, tuple)):
            raise ValueError("MODEL_PUBLIC_BADGES must decode to a list")
        key_re = re.compile(MODEL_PUBLIC_BADGE_KEY_PATTERN)
        badges: list[tuple[str, str, str]] = []
        for entry in raw:
            if isinstance(entry, dict):
                key, label, label_en = entry.get("key"), entry.get("label"), entry.get("label_en")
            elif isinstance(entry, (list, tuple)) and len(entry) == 3:
                key, label, label_en = entry
            else:
                raise ValueError(f"MODEL_PUBLIC_BADGES entry must be an object: {entry!r}")
            if not isinstance(key, str) or not key_re.match(key):
                raise ValueError(f"MODEL_PUBLIC_BADGES key is invalid: {key!r}")
            if not isinstance(label, str) or not label.strip():
                raise ValueError(f"MODEL_PUBLIC_BADGES label is required for {key!r}")
            label_en_text = label_en.strip() if isinstance(label_en, str) else ""
            if any(existing[0] == key for existing in badges):
                raise ValueError(f"MODEL_PUBLIC_BADGES key is duplicated: {key!r}")
            badges.append((key, label.strip(), label_en_text or label.strip()))
        return tuple(badges)

    @field_validator("model_vendor_logo_url_prefixes", mode="before")
    @classmethod
    def _parse_model_vendor_logo_url_prefixes(
        cls, value: Any, info: ValidationInfo
    ) -> tuple[str, ...]:
        """Accept a comma-separated string or JSON array of https prefixes.

        ``http://`` prefixes are accepted only with
        ``MODEL_VENDOR_LOGO_ALLOW_HTTP`` on.
        """
        schemes: tuple[str, ...] = (MODEL_VENDOR_LOGO_URL_SCHEME,)
        if info.data.get("model_vendor_logo_allow_http") is True:
            schemes += (MODEL_VENDOR_LOGO_URL_HTTP_SCHEME,)
        if value is None:
            return ()
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return ()
            if text.startswith("["):
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError as exc:
                    raise ValueError(
                        "MODEL_VENDOR_LOGO_URL_PREFIXES must be comma-separated or a JSON array"
                    ) from exc
                if not isinstance(parsed, list):
                    raise ValueError("MODEL_VENDOR_LOGO_URL_PREFIXES must decode to a list")
                entries: list[Any] = parsed
            else:
                entries = text.split(",")
        elif isinstance(value, (list, tuple)):
            entries = list(value)
        else:
            raise ValueError("MODEL_VENDOR_LOGO_URL_PREFIXES must be a string or list")
        prefixes: list[str] = []
        for entry in entries:
            prefix = str(entry).strip()
            if not prefix:
                continue
            if not prefix.lower().startswith(schemes):
                raise ValueError(
                    "MODEL_VENDOR_LOGO_URL_PREFIXES entry must be https "
                    f"(http needs MODEL_VENDOR_LOGO_ALLOW_HTTP): {prefix!r}"
                )
            if prefix not in prefixes:
                prefixes.append(prefix)
        return tuple(prefixes)

    @field_validator(
        "upstream_quota_error_types",
        "upstream_quota_message_keywords",
        "upstream_context_length_error_types",
        "upstream_context_length_message_keywords",
        mode="before",
    )
    @classmethod
    def _parse_upstream_quota_terms(cls, value: Any) -> tuple[str, ...]:
        """Accept a comma-separated string or JSON array of non-empty strings.

        Entries are stripped and lower-cased (matching is case-insensitive);
        blank entries are dropped and duplicates collapse. ``None`` / blank
        yields ``()`` which disables that rule group.
        """
        if value is None:
            return ()
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return ()
            if text.startswith("["):
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError as exc:
                    raise ValueError(
                        "UPSTREAM_QUOTA_* lists must be a comma-separated string or JSON array"
                    ) from exc
                if not isinstance(parsed, list):
                    raise ValueError("UPSTREAM_QUOTA_* JSON form must decode to a list")
                raw_entries: list[Any] = parsed
            else:
                raw_entries = text.split(",")
        elif isinstance(value, (list, tuple)):
            raw_entries = list(value)
        else:
            raise ValueError(
                f"UPSTREAM_QUOTA_* lists must be a string or list; got {type(value).__name__}"
            )
        terms: list[str] = []
        for raw in raw_entries:
            if not isinstance(raw, str):
                raise ValueError(f"UPSTREAM_QUOTA_* entries must be strings; got {raw!r}")
            term = raw.strip().lower()
            if term and term not in terms:
                terms.append(term)
        return tuple(terms)

    @field_validator("messages_stream_prefirst_backoff_ms", mode="before")
    @classmethod
    def _parse_messages_stream_prefirst_backoff_ms(cls, value: Any) -> tuple[int, ...]:
        """Accept a comma-separated string or JSON array of non-negative milliseconds.

        Blank entries are dropped (trailing comma tolerated); a blank value
        yields ``()`` (no wait). Booleans, fractions, negatives and values above
        ``MESSAGES_STREAM_PREFIRST_BACKOFF_MS_LIMIT`` fail at boot.
        """
        env_name = "MESSAGES_STREAM_PREFIRST_BACKOFF_MS"
        if value is None:
            return ()
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return ()
            if text.startswith("["):
                try:
                    parsed = json.loads(text)
                except json.JSONDecodeError as exc:
                    raise ValueError(
                        f"{env_name} must be a comma-separated string or JSON array of integers"
                    ) from exc
                if not isinstance(parsed, list):
                    raise ValueError(f"{env_name} JSON form must decode to a list of integers")
                raw_entries: list[Any] = parsed
            else:
                raw_entries = [part.strip() for part in text.split(",") if part.strip()]
        elif isinstance(value, (list, tuple)):
            raw_entries = list(value)
        else:
            raise ValueError(f"{env_name} must be a string or list; got {type(value).__name__}")
        delays: list[int] = []
        for raw in raw_entries:
            if isinstance(raw, bool):
                raise ValueError(f"{env_name} entries must be integers; got {raw!r}")
            if isinstance(raw, int):
                delay = raw
            elif isinstance(raw, str):
                try:
                    delay = int(raw)
                except ValueError as exc:
                    raise ValueError(f"{env_name} entries must be integers; got {raw!r}") from exc
            else:
                raise ValueError(f"{env_name} entries must be integers; got {raw!r}")
            if delay < 0 or delay > MESSAGES_STREAM_PREFIRST_BACKOFF_MS_LIMIT:
                raise ValueError(
                    f"{env_name} entries must lie in "
                    f"[0, {MESSAGES_STREAM_PREFIRST_BACKOFF_MS_LIMIT}]; got {delay}"
                )
            delays.append(delay)
        return tuple(delays)

    @field_validator("image_rate_limit_per_provider", mode="before")
    @classmethod
    def _parse_image_rate_limit_per_provider(cls, value: Any) -> Any:
        """Accept either a dict or a JSON-string env value.

        Mirrors :meth:`_parse_image_models_inline`: pydantic-settings
        will not auto-decode JSON for ``dict[str, int]`` env values, so
        operators set ``IMAGE_RATE_LIMIT_PER_PROVIDER='{"azure_openai":4}'``
        in their ``.env`` and we decode here. Empty strings preserve
        the empty-dict default so ``unset`` and ``""`` behave the same.
        """
        if value is None or value == "":
            return {}
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except json.JSONDecodeError as exc:
                raise ValueError(
                    "IMAGE_RATE_LIMIT_PER_PROVIDER must be a JSON object string"
                ) from exc
            if not isinstance(parsed, dict):
                raise ValueError("IMAGE_RATE_LIMIT_PER_PROVIDER must decode to a JSON object")
            _validate_rate_limit_overrides(parsed)
            return parsed
        if isinstance(value, dict):
            _validate_rate_limit_overrides(value)
        return value


def _validate_rate_limit_overrides(value: dict[str, Any]) -> None:
    """Reject lossy env parsing before Pydantic coerces values to int."""
    for provider, limit in value.items():
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
            raise ValueError(
                "IMAGE_RATE_LIMIT_PER_PROVIDER values must be positive "
                f"integers; provider '{provider}' got {limit!r}"
            )


# Public env name + raw separator used by
# :meth:`Settings._parse_image_reference_extra_trusted_hosts`. Centralised
# so the error messages, docs, and tests never drift between the field
# definition and its parser.
IMAGE_REFERENCE_EXTRA_TRUSTED_HOSTS_ENV: str = "IMAGE_REFERENCE_EXTRA_TRUSTED_HOSTS"
_IMAGE_REFERENCE_EXTRA_TRUSTED_HOSTS_SEPARATOR: str = ","


def _normalise_trusted_host_entry(raw: Any, *, env_name: str) -> str:
    """Coerce one allow-list entry into the canonical hostname form.

    Returns ``""`` for entries that should be dropped silently
    (empty / pure whitespace). Raises :class:`ValueError` for shapes
    that would mask a SSRF-policy mistake (non-string, embedded path,
    literal IP). Lowercases the result so the validator's comparison
    is case-insensitive without re-normalising at the call site.
    """
    if raw is None:
        return ""
    if not isinstance(raw, str):
        raise ValueError(f"{env_name} entries must be strings; got {type(raw).__name__}")
    text = raw.strip().strip("[]").lower()
    if not text:
        return ""
    if "/" in text or " " in text:
        # ``/`` / whitespace would let an operator slip in CIDRs or
        # arbitrary URL fragments; the allow-list is hostname-only.
        raise ValueError(
            f"{env_name} entries must be bare hostnames (no '/' or whitespace); got {raw!r}"
        )
    try:
        # Literal IPs would silently bypass the validator's strict
        # literal-IP branch if added here; refuse to broaden that
        # surface via configuration.
        import ipaddress

        ipaddress.ip_address(text)
    except ValueError:
        return text
    raise ValueError(f"{env_name} entries must be hostnames, not literal IPs; got {raw!r}")


@lru_cache
def get_settings() -> Settings:
    """
    Load application settings from environment and optional ``.env.{APP_ENV}`` file.

    Normalizes ``DATABASE_URL`` to the asyncpg SQLAlchemy scheme and validates it.

    :return: cached ``Settings`` instance ready for dependency wiring.
    :raises ConfigurationException: when ``DATABASE_URL`` is not PostgreSQL asyncpg.
    """
    env = os.getenv("APP_ENV", "dev")
    env_file = Path(__file__).resolve().parents[2] / f".env.{env}"
    # Me 本地核心（MH_DISTRIBUTION=me）不读仓库里的 .env.<APP_ENV>：那是服务端的密钥和库地址。
    if env_file.is_file() and not env_requests_me():
        load_dotenv(env_file, override=False)
    settings = Settings()

    if settings.database_url.startswith("postgres://"):
        settings.database_url = (
            "postgresql+asyncpg://" + settings.database_url[len("postgres://") :]
        )
    elif settings.database_url.startswith("postgresql://"):
        settings.database_url = (
            "postgresql+asyncpg://" + settings.database_url[len("postgresql://") :]
        )

    if not settings.database_url.startswith("postgresql+asyncpg://"):
        scheme = (
            settings.database_url.split(":", 1)[0] if ":" in settings.database_url else "unknown"
        )
        raise ConfigurationException(
            f"Only PostgreSQL(asyncpg) is supported. Current DATABASE_URL scheme is '{scheme}'."
        )
    return settings


class OssSettings:
    """
    Object storage settings for platform file uploads.
    """

    def __init__(self, settings: Settings) -> None:
        self.endpoint = (settings.oss_endpoint or "").strip()
        self.bucket = (settings.oss_bucket or "").strip()
        self.access_key_id = (settings.oss_access_key_id or "").strip()
        self.access_key_secret = (settings.oss_access_key_secret or "").strip()
        self.public_base_url = (
            settings.oss_public_base_url.strip() if settings.oss_public_base_url else None
        )
        self.object_prefix = settings.oss_object_prefix.strip().strip("/")

    def validate_for_upload(self) -> None:
        missing = [
            name
            for name, value in {
                "OSS_ENDPOINT": self.endpoint,
                "OSS_BUCKET": self.bucket,
                "OSS_ACCESS_KEY_ID": self.access_key_id,
                "OSS_ACCESS_KEY_SECRET": self.access_key_secret,
            }.items()
            if not value
        ]
        if missing:
            raise ConfigurationException(
                "OSS upload is not configured; missing " + ", ".join(missing)
            )
