"""Azure OpenAI image REST literals for the hub adapter.

Migrated from ``azure_openai_backend/app/gateways/azure_openai_constants.py``.
This module is the **single source of truth** for Azure REST path
segments, multipart form-field names, JSON body field names, and
``usage`` field names within the hub. Any other module that needs an
Azure literal MUST import it from here; introducing a parallel literal
breaks the migration audit trail.
"""

from __future__ import annotations

# ── REST path segments / operation names ────────────────────────────────────

OPERATION_GENERATIONS: str = "generations"
OPERATION_EDITS: str = "edits"

PATH_IMAGES_GENERATIONS: str = "/images/generations"
PATH_IMAGES_EDITS: str = "/images/edits"
PATH_DEPLOYMENTS_PREFIX: str = "/openai/deployments/"

# Azure gpt-image-* generation and edit features such as transparent
# backgrounds require the preview image API version. Keep SQL rows immutable;
# the adapter upgrades legacy request URLs at runtime.
LEGACY_IMAGE_API_VERSION: str = "2024-02-01"
IMAGE_API_VERSION: str = "2025-04-01-preview"

# Substring presence check on full generation URLs to decide whether the
# upstream URL already encodes a deployment (in which case ``model`` is
# omitted from the body to avoid Azure rejecting duplicated identifiers).
PATH_DEPLOYMENTS_SEGMENT: str = "/deployments/"


# ── Auth header names ───────────────────────────────────────────────────────

HEADER_API_KEY: str = "Api-Key"
HEADER_AUTHORIZATION: str = "Authorization"
HEADER_CONTENT_TYPE: str = "Content-Type"
CONTENT_TYPE_JSON: str = "application/json"


# ── Common JSON body / multipart form field names ───────────────────────────

FIELD_PROMPT: str = "prompt"
FIELD_N: str = "n"
FIELD_SIZE: str = "size"
FIELD_QUALITY: str = "quality"
FIELD_OUTPUT_FORMAT: str = "output_format"
FIELD_MODEL: str = "model"
FIELD_BACKGROUND: str = "background"
FIELD_OUTPUT_COMPRESSION: str = "output_compression"
FIELD_INPUT_FIDELITY: str = "input_fidelity"

FIELD_IMAGE_ARRAY: str = "image[]"
FIELD_MASK: str = "mask"


# ── Response field names ────────────────────────────────────────────────────

FIELD_DATA: str = "data"
FIELD_B64_JSON: str = "b64_json"
FIELD_CREATED: str = "created"
FIELD_USAGE: str = "usage"
FIELD_ERROR: str = "error"
FIELD_CODE: str = "code"
FIELD_MESSAGE: str = "message"


# ── Usage sub-fields (treated as upstream-stable shape) ─────────────────────

USAGE_INPUT_TOKENS: str = "input_tokens"
USAGE_OUTPUT_TOKENS: str = "output_tokens"
USAGE_TOTAL_TOKENS: str = "total_tokens"
USAGE_INPUT_TOKENS_DETAILS: str = "input_tokens_details"
USAGE_OUTPUT_TOKENS_DETAILS: str = "output_tokens_details"


# ── Default values ──────────────────────────────────────────────────────────

# Default extra `extra.azure.*` keys that the adapter understands; consumers
# at the schema layer must reject unknown keys before they reach the adapter.
EXTRA_AZURE_NAMESPACE: str = "azure"
EXTRA_AZURE_BACKGROUND: str = "background"
EXTRA_AZURE_INPUT_FIDELITY: str = "input_fidelity"
EXTRA_AZURE_OUTPUT_COMPRESSION: str = "output_compression"
EXTRA_AZURE_MASK_URL: str = "mask_url"
EXTRA_AZURE_OUTPUT_FORMAT: str = "output_format"

# Upstream codes Azure uses to signal Responsible AI / content moderation.
# Kept narrow on purpose: anything else surfaced via 422 is a payload
# validation problem, not moderation.
CONTENT_FILTER_UPSTREAM_CODES: frozenset[str] = frozenset(
    {
        "content_filter",
        "content_policy_violation",
        "jailbreak",
        "responsibleai_policy_violation",
    }
)

# MIME mapping for response normalization.
MIME_BY_OUTPUT_FORMAT: dict[str, str] = {
    "png": "image/png",
    "jpeg": "image/jpeg",
    "jpg": "image/jpeg",
    "webp": "image/webp",
}
