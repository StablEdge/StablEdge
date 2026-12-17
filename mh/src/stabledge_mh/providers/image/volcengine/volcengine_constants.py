"""Volcengine Ark image REST literals for the hub adapter.

This module is the **single source of truth** for Volcengine Ark
``/api/v3/images/generations`` request body fields, response body
fields, ``usage`` sub-fields, header names, and the narrow
``extra.volcengine.*`` namespace recognised by the request builder.
Other modules in the Volcengine subdomain MUST import literals from
here; introducing a parallel string elsewhere breaks the audit trail
between ``app/providers/image/volcengine/MODELS.md`` and runtime
code.

The ``mode`` string literals themselves live in
``app/config/constants.py`` so the unified API schema, the
application-service validator, the model-discovery response schema
and the Volcengine adapter all agree on one set of values. This
module **re-exports** them under the local ``MODE_*`` names so
existing Volcengine call sites do not need to learn a second naming
scheme; the Volcengine-specific structural groupings
(``VOLCENGINE_MODES_SINGLE_REFERENCE`` /
``VOLCENGINE_MODES_MULTI_REFERENCE``) stay here because they are not
cross-provider concepts.

Reference: https://www.volcengine.com/docs/82379/1541523
"""

from __future__ import annotations

from stabledge_mh.config.constants import (
    IMAGE_MODE_EDIT_ALLOWED,
    IMAGE_MODE_GENERATION_ALLOWED,
    IMAGE_MODE_GROUP_OUTPUT,
    IMAGE_MODE_IMAGE_TO_IMAGE,
    IMAGE_MODE_IMAGE_TO_IMAGES,
    IMAGE_MODE_IMAGES_TO_IMAGE,
    IMAGE_MODE_IMAGES_TO_IMAGES,
    IMAGE_MODE_SINGLE_OUTPUT,
    IMAGE_MODE_TEXT_TO_IMAGE,
    IMAGE_MODE_TEXT_TO_IMAGES,
)

# ── REST path segments ──────────────────────────────────────────────────────

# Both ``/v1/image/generations`` and ``/v1/image/edits`` translate to the
# same upstream path. The hub adapter selects between text-to-image,
# image-to-image, and (multi-)reference group generation by setting
# ``image`` and ``sequential_image_generation`` rather than swapping the
# path.
PATH_IMAGES_GENERATIONS: str = "/images/generations"


# ── Header names ────────────────────────────────────────────────────────────

HEADER_AUTHORIZATION: str = "Authorization"
HEADER_CONTENT_TYPE: str = "Content-Type"
CONTENT_TYPE_JSON: str = "application/json"
AUTHORIZATION_BEARER_PREFIX: str = "Bearer "


# ── Request body field names ────────────────────────────────────────────────

FIELD_MODEL: str = "model"
FIELD_PROMPT: str = "prompt"
FIELD_IMAGE: str = "image"
FIELD_SIZE: str = "size"
FIELD_RESPONSE_FORMAT: str = "response_format"
FIELD_WATERMARK: str = "watermark"
FIELD_OUTPUT_FORMAT: str = "output_format"
FIELD_SEQUENTIAL_IMAGE_GENERATION: str = "sequential_image_generation"
FIELD_SEQUENTIAL_IMAGE_GENERATION_OPTIONS: str = "sequential_image_generation_options"
FIELD_MAX_IMAGES: str = "max_images"
FIELD_OPTIMIZE_PROMPT_OPTIONS: str = "optimize_prompt_options"
FIELD_OPTIMIZE_PROMPT_MODE: str = "mode"

# Sequential image generation enumeration. ``auto`` lets the model
# return a group; ``disabled`` always returns one image.
SEQUENTIAL_DISABLED: str = "disabled"
SEQUENTIAL_AUTO: str = "auto"


# ── Response body field names ───────────────────────────────────────────────

FIELD_DATA: str = "data"
FIELD_URL: str = "url"
FIELD_B64_JSON: str = "b64_json"
FIELD_DATA_SIZE: str = "size"
FIELD_DATA_ERROR: str = "error"
FIELD_CREATED: str = "created"
FIELD_USAGE: str = "usage"
FIELD_ERROR: str = "error"
FIELD_CODE: str = "code"
FIELD_MESSAGE: str = "message"
FIELD_MODEL_RESPONSE: str = "model"


# ── Usage sub-fields (treated as upstream-stable shape) ─────────────────────

USAGE_GENERATED_IMAGES: str = "generated_images"
USAGE_OUTPUT_TOKENS: str = "output_tokens"
USAGE_TOTAL_TOKENS: str = "total_tokens"
USAGE_TOOL_USAGE: str = "tool_usage"
USAGE_WEB_SEARCH: str = "web_search"


# ── Mode literals (unified ``mode`` field) ──────────────────────────────────

# Volcengine Seedream ships six image generation/edit modes. The
# canonical string values live in ``app/config/constants.py``
# (``IMAGE_MODE_*``) so the unified schema, application validator,
# model-discovery response and adapter agree on one set of literals.
# The local ``MODE_*`` aliases keep the Volcengine subdomain's
# historical naming scheme so call-site diffs stay minimal while the
# audit trail to a single source of truth is preserved.
MODE_TEXT_TO_IMAGE: str = IMAGE_MODE_TEXT_TO_IMAGE
MODE_TEXT_TO_IMAGES: str = IMAGE_MODE_TEXT_TO_IMAGES
MODE_IMAGE_TO_IMAGE: str = IMAGE_MODE_IMAGE_TO_IMAGE
MODE_IMAGES_TO_IMAGE: str = IMAGE_MODE_IMAGES_TO_IMAGE
MODE_IMAGE_TO_IMAGES: str = IMAGE_MODE_IMAGE_TO_IMAGES
MODE_IMAGES_TO_IMAGES: str = IMAGE_MODE_IMAGES_TO_IMAGES

# Endpoint and output groupings reuse the cross-module tuples from
# ``app/config/constants.py``; only the reference-count groupings
# (single-image vs. multi-image input) remain Volcengine-specific
# because no other provider declares that axis today.
VOLCENGINE_MODES_GENERATION: frozenset[str] = frozenset(IMAGE_MODE_GENERATION_ALLOWED)
VOLCENGINE_MODES_EDIT: frozenset[str] = frozenset(IMAGE_MODE_EDIT_ALLOWED)
VOLCENGINE_MODES_SINGLE_REFERENCE: frozenset[str] = frozenset(
    {MODE_IMAGE_TO_IMAGE, MODE_IMAGE_TO_IMAGES}
)
VOLCENGINE_MODES_MULTI_REFERENCE: frozenset[str] = frozenset(
    {MODE_IMAGES_TO_IMAGE, MODE_IMAGES_TO_IMAGES}
)
VOLCENGINE_MODES_SINGLE_OUTPUT: frozenset[str] = frozenset(IMAGE_MODE_SINGLE_OUTPUT)
VOLCENGINE_MODES_GROUP_OUTPUT: frozenset[str] = frozenset(IMAGE_MODE_GROUP_OUTPUT)
VOLCENGINE_ALL_MODES: tuple[str, ...] = (
    MODE_TEXT_TO_IMAGE,
    MODE_TEXT_TO_IMAGES,
    MODE_IMAGE_TO_IMAGE,
    MODE_IMAGES_TO_IMAGE,
    MODE_IMAGE_TO_IMAGES,
    MODE_IMAGES_TO_IMAGES,
)


# ── Extra namespace ─────────────────────────────────────────────────────────

# Hub-side ``extra.volcengine.*`` keys understood by the request
# builder. Anything outside this whitelist is dropped on the wire so
# experimental fields cannot escape the unified contract.
#
# Notable (and intentional) exclusions:
#
# * ``sequential_image_generation``, ``max_images`` and
#   ``disable_sequential`` are NOT exposed as extras anymore. Sequential
#   output is now driven by the unified ``mode`` field; this keeps
#   ``weight=command.n`` aligned with the upstream image count.
# * ``mode`` is mirrored under ``extra.volcengine.mode`` as a
#   compatibility entry, but the top-level ``request.mode`` field
#   takes precedence when both are present.
EXTRA_VOLCENGINE_NAMESPACE: str = "volcengine"
EXTRA_VOLCENGINE_WATERMARK: str = "watermark"
EXTRA_VOLCENGINE_OUTPUT_FORMAT: str = "output_format"
EXTRA_VOLCENGINE_OPTIMIZE_PROMPT_MODE: str = "optimize_prompt_mode"
EXTRA_VOLCENGINE_MODE: str = "mode"


# ── Upstream error codes that map to content-safety / moderation ────────────

CONTENT_FILTER_UPSTREAM_CODES: frozenset[str] = frozenset(
    {
        "content_filter",
        "content_policy_violation",
        "responsibleai_policy_violation",
        "image_safety_policy_violation",
    }
)


# ── Default response format / output format ─────────────────────────────────

# The hub forwards the canonical ``response_format`` (``url`` /
# ``b64_json``) verbatim; ``output_format`` is only emitted when the
# model supports it (currently 5.0 lite).
DEFAULT_OUTPUT_FORMAT: str = "jpeg"
