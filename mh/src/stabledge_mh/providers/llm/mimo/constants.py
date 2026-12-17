"""Xiaomi MiMo constants (single source of truth for MiMo literals).

Kept dependency-free so :mod:`app.providers.llm.provider_runtime_catalog`
can import it without import cycles.
"""

# Catalog adapter key for ``RuntimeAdapterChannel.MESSAGES_UNIFIED`` of the
# ``mimo/mimo_official`` runtime: a ``GeneralMessagesAdapter`` instance bound to
# ``MIMO_MESSAGES_ENDPOINT_PROFILE`` (see ``endpoint.py``).
ADAPTER_KEY_MIMO_MESSAGES = "mimo_messages"

# Profile label surfaced in upstream / THINKING-TRACE logs.
MIMO_MESSAGES_PROFILE_LABEL = "mimo_anthropic_messages"

# Credential base URLs are stored in OpenAI-wire form
# (``https://api.xiaomimimo.com/v1``); the Anthropic-compatible endpoint lives
# under ``https://api.xiaomimimo.com/anthropic`` (POST ``/anthropic/v1/messages``).
MIMO_OPENAI_BASE_PATH_SUFFIX = "/v1"
MIMO_ANTHROPIC_BASE_PATH_SUFFIX = "/anthropic"
