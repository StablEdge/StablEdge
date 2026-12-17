"""Vertex AI image REST literals + sentinels for the hub adapter.

Migrated from ``vertex_ai_backend/app/core/exceptions.py`` (vendor
codes) and ``app/gateways/vertex_image_gateway.py`` (default
modalities). This module is the single source of truth for Vertex
literals within model-hub; any other module needing one MUST import
it from here.
"""

from __future__ import annotations

# ── Sentinels ──────────────────────────────────────────────────────────────

# Non-secret placeholder used by ``EnvBackedImageApiKeySelector`` for
# Vertex Project + ADC mode. The Vertex adapter reads
# ``ProviderCredential.extra_config["credential_kind"]`` instead of the
# api_key field; the placeholder is here only to keep the dataclass
# contract well-typed. Adapters MUST NOT echo this value to vendor.
VERTEX_PROJECT_ADC_PLACEHOLDER: str = "__vertex_project_adc__"

CREDENTIAL_KIND_API_KEY: str = "api_key"
CREDENTIAL_KIND_PROJECT_ADC: str = "project_adc"


# ── Defaults ───────────────────────────────────────────────────────────────

# Gemini image preview accepts both TEXT + IMAGE; matches the default
# locked in ``vertex_ai_backend/app/gateways/vertex_image_gateway.py``.
DEFAULT_RESPONSE_MODALITIES: tuple[str, ...] = ("TEXT", "IMAGE")

# Aspect-ratio / image-size are forwarded as-is to ``ImageConfig``; hub
# does not enumerate vendor values. Defaults come from the request /
# YAML default_params, not from this module.

# ── Extra namespace ────────────────────────────────────────────────────────

EXTRA_VERTEX_NAMESPACE: str = "vertex"
# Vertex-specific fields that the request layer accepts but the
# adapter intentionally does NOT forward to the SDK (matches
# vertex_ai_backend's current behaviour). Future activation requires
# explicit Vertex support.
EXTRA_VERTEX_THINKING_LEVEL: str = "thinking_level"
EXTRA_VERTEX_INCLUDE_THOUGHTS: str = "include_thoughts"

# ── Default MIME for raw bytes parts ───────────────────────────────────────

DEFAULT_REFERENCE_MIME: str = "image/png"
DEFAULT_RESPONSE_MIME: str = "image/png"
