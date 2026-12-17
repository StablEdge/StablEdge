"""OpenAI provider: cross-module constants.

Currently scoped to **runtime adapter keys** — stable string handles
that the runtime catalogue
(:mod:`app.providers.llm.provider_runtime_catalog`) uses to address
the OpenAI adapter instances bound by
:class:`app.services.provider_adapter_router.ProviderAdapterRouter`.
Keep wire-format / HTTP / streaming literals out of this file: those
belong next to the adapter that owns them. This module exists so that
adding a new OpenAI runtime variant (e.g. an Azure entry) does not
have to touch ``provider_runtime_catalog.py`` for a typo-prone string
literal — the catalogue references the constants here.
"""

from __future__ import annotations

# Adapter instance keys for OpenAI-flavoured runtimes. The values are
# the literal strings stored in
# ``ProviderAdapterRouter._adapter_instances_by_key``; changing one
# requires updating both the router wiring and the catalogue row.
ADAPTER_KEY_OPENAI_CHAT_COMPLETIONS = "openai_chat_completions"
ADAPTER_KEY_OPENAI_RESPONSES = "openai_responses"
ADAPTER_KEY_OPENAI_FILES = "openai_files"
