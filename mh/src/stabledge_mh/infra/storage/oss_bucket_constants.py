"""Contract constants for the OSS multi-bucket + failover stack.

This module is the single source of truth for every literal that
participates in the OSS YAML schema, the failover decorator, and the
circuit breaker. Anything that would otherwise be a magic string or
magic number lives here: the rest of the OSS modules import their
literals from this file so a one-line change updates every consumer
in lock-step.

Relation to the rest of the OSS stack:

* :mod:`app.services.yaml_oss_bucket_validators` consumes the regex
  patterns, length / weight bounds, and YAML key constants when
  rejecting malformed input.
* :mod:`app.services.yaml_oss_bucket_loader` uses the same YAML key
  constants when reading the parsed dictionary so the loader and
  validators agree on which key names are legal.
* :mod:`app.infra.storage.failover_object_storage` reads
  :data:`OSS_FAILOVER_DEFAULTS` whenever the YAML omits a section.
* :mod:`app.infra.storage.circuit_breaker` reads the breaker default
  sub-mapping for the same reason.
* :mod:`app.infra.storage.storage_errors` returns
  :class:`StorageErrorKind` members; the loader maps the
  ``retryable_errors`` YAML list onto this enum.

Not the place for:

* Service identifiers — those live in
  :class:`app.domain.enums.oss_service_enum.OssServiceEnum`.
* Role identifiers — those live in
  :class:`app.domain.enums.oss_bucket_role_enum.OssBucketRoleEnum`.
* Anything provider-specific (oss2 / httpx exception classes). The
  classifier in :mod:`app.infra.storage.storage_errors` owns those
  imports so this module can stay dependency-free.
"""

from __future__ import annotations

import re
from enum import Enum
from types import MappingProxyType
from typing import Mapping

# ---------------------------------------------------------------------------
# Bucket name regex + length bounds.
#
# Bucket ``name`` is the circuit-breaker key and the audit-trail key for
# multi-bucket pin / failover diagnostics. Only lowercase ASCII letters,
# digits, and hyphens are allowed so the same string can land in URLs,
# log fields, and Prometheus labels without escaping.
# ---------------------------------------------------------------------------

OSS_BUCKET_NAME_RE: re.Pattern[str] = re.compile(r"^[a-z0-9-]+$")
OSS_BUCKET_NAME_MIN_LEN: int = 3
OSS_BUCKET_NAME_MAX_LEN: int = 64


# ---------------------------------------------------------------------------
# Bucket weight bounds.
#
# Failover candidate ordering uses ``weight`` to bias selection within
# one role tier. Allow a generous range so operators can express "10x
# more capacity here" without recompiling.
# ---------------------------------------------------------------------------

OSS_BUCKET_WEIGHT_MIN: int = 1
OSS_BUCKET_WEIGHT_MAX: int = 10_000


# ---------------------------------------------------------------------------
# Endpoint host regex.
#
# After ``https?://`` stripping and lowercasing, the host must match
# Aliyun public OSS regional endpoints, e.g. ``oss-cn-shanghai.aliyuncs.com``.
# The negative look-ahead rejects ``-internal.`` endpoints (VPC-only
# hosts that would be unreachable from public CDN consumers) and the
# regex shape rejects custom hosts and HTTP scheme entirely.
# ---------------------------------------------------------------------------

OSS_ENDPOINT_HOST_RE: re.Pattern[str] = re.compile(r"^oss-(?!.*-internal\.).*\.aliyuncs\.com$")


# ---------------------------------------------------------------------------
# Failover defaults.
#
# Used whenever the YAML omits a ``failover`` section or one of its
# fields. The values match the defaults documented in
# ``config/oss_buckets.example.yaml``; updating the example must update
# this mapping too.
# ---------------------------------------------------------------------------

OSS_FAILOVER_DEFAULT_MAX_ATTEMPTS: int = 2
OSS_FAILOVER_DEFAULT_FAILURE_THRESHOLD: int = 5
OSS_FAILOVER_DEFAULT_OPEN_SECONDS: int = 30
OSS_FAILOVER_DEFAULT_HALF_OPEN_PROBE_COUNT: int = 1

# Frozen mapping so callers can ``OSS_FAILOVER_DEFAULTS["max_attempts"]``
# without worrying about accidental mutation.
OSS_FAILOVER_DEFAULTS: Mapping[str, int] = MappingProxyType(
    {
        "max_attempts": OSS_FAILOVER_DEFAULT_MAX_ATTEMPTS,
        "failure_threshold": OSS_FAILOVER_DEFAULT_FAILURE_THRESHOLD,
        "open_seconds": OSS_FAILOVER_DEFAULT_OPEN_SECONDS,
        "half_open_probe_count": OSS_FAILOVER_DEFAULT_HALF_OPEN_PROBE_COUNT,
    }
)


# ---------------------------------------------------------------------------
# Defaults section key names.
#
# Independent from failover so a future addition (e.g. multipart
# threshold) does not collide with the breaker keys above.
# ---------------------------------------------------------------------------

OSS_DEFAULTS_REQUEST_TIMEOUT_SECONDS: int = 30


# ---------------------------------------------------------------------------
# Endpoint scheme literals.
#
# ``oss2.Bucket`` accepts both bare hosts (``oss-cn-shanghai.aliyuncs.com``)
# and full URLs. A bare host silently degrades to plain HTTP on port 80,
# which the 2026-05-14 smoke run revealed as a recurring cause of
# ``Connection aborted`` / ``Read timed out`` against the hub's bucket from
# the Beijing worker. Centralising the scheme + prefix here lets the
# storage adapter normalise endpoints without sprinkling literal
# ``"https://"`` strings across the runtime.
# ---------------------------------------------------------------------------

OSS_ENDPOINT_HTTPS_SCHEME: str = "https"
OSS_ENDPOINT_HTTPS_PREFIX: str = f"{OSS_ENDPOINT_HTTPS_SCHEME}://"
OSS_ENDPOINT_HTTP_PREFIX: str = "http://"


# ---------------------------------------------------------------------------
# YAML key constants.
#
# Every YAML key the loader and validators recognise lives in this
# enum. The enum's ``value`` is the literal string that appears in
# the YAML file; ``OssYamlKey.SERVICE.value`` is the only place a
# raw ``"service"`` literal is allowed in the codebase.
# ---------------------------------------------------------------------------


class OssYamlKey(str, Enum):
    """Whitelist of YAML keys the loader recognises."""

    # Top-level
    VERSION = "version"
    DEFAULTS = "defaults"
    FAILOVER = "failover"
    BUCKETS = "buckets"

    # Bucket-level
    NAME = "name"
    SERVICE = "service"
    ROLE = "role"
    ENABLED = "enabled"
    WEIGHT = "weight"
    ENDPOINT = "endpoint"
    BUCKET = "bucket"
    PUBLIC_BASE_URL = "public_base_url"
    REGION = "region"
    CREDENTIALS = "credentials"

    # Credentials
    ACCESS_KEY_ID_ENV = "access_key_id_env"
    ACCESS_KEY_SECRET_ENV = "access_key_secret_env"

    # Defaults
    REQUEST_TIMEOUT_SECONDS = "request_timeout_seconds"

    # Failover
    MAX_ATTEMPTS = "max_attempts"
    RETRYABLE_ERRORS = "retryable_errors"
    CIRCUIT_BREAKER = "circuit_breaker"

    # Circuit breaker
    FAILURE_THRESHOLD = "failure_threshold"
    OPEN_SECONDS = "open_seconds"
    HALF_OPEN_PROBE_COUNT = "half_open_probe_count"


# Convenience frozensets used by validators. Defined explicitly (not
# computed) so the contract is obvious from reading this file alone.

OSS_YAML_TOP_LEVEL_KEYS: frozenset[str] = frozenset(
    {
        OssYamlKey.VERSION.value,
        OssYamlKey.DEFAULTS.value,
        OssYamlKey.FAILOVER.value,
        OssYamlKey.BUCKETS.value,
    }
)

OSS_YAML_BUCKET_KEYS: frozenset[str] = frozenset(
    {
        OssYamlKey.NAME.value,
        OssYamlKey.SERVICE.value,
        OssYamlKey.ROLE.value,
        OssYamlKey.ENABLED.value,
        OssYamlKey.WEIGHT.value,
        OssYamlKey.ENDPOINT.value,
        OssYamlKey.BUCKET.value,
        OssYamlKey.PUBLIC_BASE_URL.value,
        OssYamlKey.REGION.value,
        OssYamlKey.CREDENTIALS.value,
    }
)

OSS_YAML_CREDENTIALS_KEYS: frozenset[str] = frozenset(
    {
        OssYamlKey.ACCESS_KEY_ID_ENV.value,
        OssYamlKey.ACCESS_KEY_SECRET_ENV.value,
    }
)

OSS_YAML_DEFAULTS_KEYS: frozenset[str] = frozenset({OssYamlKey.REQUEST_TIMEOUT_SECONDS.value})

OSS_YAML_FAILOVER_KEYS: frozenset[str] = frozenset(
    {
        OssYamlKey.MAX_ATTEMPTS.value,
        OssYamlKey.RETRYABLE_ERRORS.value,
        OssYamlKey.CIRCUIT_BREAKER.value,
    }
)

OSS_YAML_CIRCUIT_BREAKER_KEYS: frozenset[str] = frozenset(
    {
        OssYamlKey.FAILURE_THRESHOLD.value,
        OssYamlKey.OPEN_SECONDS.value,
        OssYamlKey.HALF_OPEN_PROBE_COUNT.value,
    }
)


# YAML schema version. Bumping the on-disk schema requires extending
# the loader to accept multiple versions in parallel; for now we
# accept exactly one to keep the cut-over discipline tight.
OSS_YAML_SCHEMA_VERSION: int = 1

# Fields that previous proposals included but the loader explicitly
# rejects. Surfaced as constants so the validator's error messages can
# point operators at the new contract.
OSS_YAML_FORBIDDEN_BUCKET_KEYS: frozenset[str] = frozenset(
    {
        # ``services`` (plural) was rejected in favour of single-value
        # ``service`` to enforce one-bucket-one-service isolation.
        "services",
        # ``upload_retries`` would suggest in-bucket retries; failover
        # is the only retry path and is owned by the decorator.
        "upload_retries",
    }
)

# Fields where bare AK / SK literals would land if the loader did not
# reject them. The credentials validator looks for these names at the
# top level of the credentials dict and refuses to load when they
# appear.
OSS_YAML_FORBIDDEN_CREDENTIALS_KEYS: frozenset[str] = frozenset(
    {"access_key_id", "access_key_secret"}
)


# ---------------------------------------------------------------------------
# Storage error classification labels.
#
# YAML ``failover.retryable_errors`` lists the labels that should
# trigger a cross-bucket retry. ``StorageErrorKind`` is the canonical
# vocabulary; the validators reject any unknown label.
# ---------------------------------------------------------------------------


class StorageErrorKind(str, Enum):
    """Canonical storage-error kinds participating in failover policy.

    The names mirror the YAML labels in
    ``config/oss_buckets.example.yaml``. Add a member here, the
    classifier in :mod:`storage_errors` only needs one extra branch
    and the validator picks up the new label automatically (the
    "extensibility" mandatory indicator).
    """

    TIMEOUT = "timeout"
    CONNECTION_ERROR = "connection_error"
    SERVER_ERROR = "server_error"
    THROTTLED = "throttled"


OSS_RETRYABLE_ERROR_KIND_VALUES: frozenset[str] = frozenset(kind.value for kind in StorageErrorKind)


# ---------------------------------------------------------------------------
# ContextVar / pin scope identifiers.
#
# The failover decorator uses ``ContextVar`` for per-request bucket
# pinning. The name lives here so tests, log fields, and the decorator
# itself agree on one literal.
# ---------------------------------------------------------------------------

OSS_PINNED_BUCKET_CONTEXTVAR_NAME: str = "model_hub.oss.pinned_bucket"


# ---------------------------------------------------------------------------
# Environment names.
#
# Wraps the ``APP_ENV`` literal so the loader can run env-existence
# checks without scattering raw strings.
# ---------------------------------------------------------------------------

OSS_APP_ENV_VARIABLE: str = "APP_ENV"
OSS_APP_ENV_PROD_VALUE: str = "prod"


__all__ = [
    "OSS_APP_ENV_PROD_VALUE",
    "OSS_APP_ENV_VARIABLE",
    "OSS_BUCKET_NAME_MAX_LEN",
    "OSS_BUCKET_NAME_MIN_LEN",
    "OSS_BUCKET_NAME_RE",
    "OSS_BUCKET_WEIGHT_MAX",
    "OSS_BUCKET_WEIGHT_MIN",
    "OSS_DEFAULTS_REQUEST_TIMEOUT_SECONDS",
    "OSS_ENDPOINT_HOST_RE",
    "OSS_ENDPOINT_HTTPS_PREFIX",
    "OSS_ENDPOINT_HTTPS_SCHEME",
    "OSS_ENDPOINT_HTTP_PREFIX",
    "OSS_FAILOVER_DEFAULTS",
    "OSS_FAILOVER_DEFAULT_FAILURE_THRESHOLD",
    "OSS_FAILOVER_DEFAULT_HALF_OPEN_PROBE_COUNT",
    "OSS_FAILOVER_DEFAULT_MAX_ATTEMPTS",
    "OSS_FAILOVER_DEFAULT_OPEN_SECONDS",
    "OSS_PINNED_BUCKET_CONTEXTVAR_NAME",
    "OSS_RETRYABLE_ERROR_KIND_VALUES",
    "OSS_YAML_BUCKET_KEYS",
    "OSS_YAML_CIRCUIT_BREAKER_KEYS",
    "OSS_YAML_CREDENTIALS_KEYS",
    "OSS_YAML_DEFAULTS_KEYS",
    "OSS_YAML_FAILOVER_KEYS",
    "OSS_YAML_FORBIDDEN_BUCKET_KEYS",
    "OSS_YAML_FORBIDDEN_CREDENTIALS_KEYS",
    "OSS_YAML_SCHEMA_VERSION",
    "OSS_YAML_TOP_LEVEL_KEYS",
    "OssYamlKey",
    "StorageErrorKind",
]
