"""Global LLM-domain runtime constants.

This module is the single source of truth for **provider-runtime-level**
identifiers shared across the LLM admin API, the runtime router and
the catalog. It deliberately holds no per-provider wire constants
(those live in ``app/providers/llm/<provider>/constants.py``) and no
HTTP-route vocabulary (that is :class:`RouteCapabilityEnum`). Three
kinds of identifiers belong here:

* **Status enum** for ``ProviderRuntimeSpec.status`` — the closed set
  of values a row may use to declare whether the adapter is wired in
  the running build.
* **Auth-style enum** for ``ProviderRuntimeSpec.auth_style`` — the
  closed set of header conventions upstreams expect (``bearer`` /
  ``x-api-key`` / ``api-key`` for Azure / gateway bearer variants).

Keeping them in ``app/config/`` rather than in the catalog file
satisfies LLM 工程化规范 §2.1 ("零魔法值原则") and §2.2 ("文件体量
规范"): the catalog file shrinks back below the 350-line guideline
and consumers that need only the vocabulary (validators, schemas,
admin handlers) do not have to import the entire catalog row tuple.
"""

from __future__ import annotations

# ---------------------------------------------------------------------------
# Provider runtime status enum
# ---------------------------------------------------------------------------
#
# ``active`` — adapter implementation exists *and* is wired into
#   ``ProviderAdapterRouter._adapter_instances_by_key``. Admin writes
#   accept this value; startup validation refuses to boot when an
#   active row references an unbound adapter.
# ``inactive`` — placeholder describing a (provider, runtime) pair
#   that the codebase plans to support but has not implemented. Public
#   GET responses hide it; admin GET with ``include_inactive=true``
#   surfaces it for operator diagnostics.

RUNTIME_STATUS_ACTIVE = "active"
RUNTIME_STATUS_INACTIVE = "inactive"

RUNTIME_STATUSES: frozenset[str] = frozenset({RUNTIME_STATUS_ACTIVE, RUNTIME_STATUS_INACTIVE})


# ---------------------------------------------------------------------------
# Provider runtime authentication style enum
# ---------------------------------------------------------------------------
#
# ``bearer``         — ``Authorization: Bearer <key>`` (OpenAI, Anthropic
#                      via ``x-api-key`` is a separate style; Anthropic's
#                      newer routes that accept Bearer are intentionally
#                      not folded in here).
# ``x_api_key``      — ``x-api-key: <key>`` (Anthropic Messages API).
# ``azure_api_key``  — ``api-key: <key>`` (Azure OpenAI deployments).

AUTH_STYLE_BEARER = "bearer"
AUTH_STYLE_X_API_KEY = "x_api_key"
AUTH_STYLE_AZURE_API_KEY = "azure_api_key"

RUNTIME_AUTH_STYLES: frozenset[str] = frozenset(
    {
        AUTH_STYLE_BEARER,
        AUTH_STYLE_X_API_KEY,
        AUTH_STYLE_AZURE_API_KEY,
    }
)
