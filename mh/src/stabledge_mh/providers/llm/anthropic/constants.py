"""Anthropic provider: cross-module constants.

Currently scoped to **runtime adapter keys** — stable string handles
that the runtime catalogue
(:mod:`app.providers.llm.provider_runtime_catalog`) uses to address
Anthropic adapter instances bound by
:class:`app.services.provider_adapter_router.ProviderAdapterRouter`.
Wire-format / SSE / message-role literals stay next to the adapter
that owns them; this file is intentionally narrow so a new Anthropic
runtime variant (e.g. an AWS Bedrock entry) only edits the catalogue
plus this constants module.
"""

from __future__ import annotations

# Adapter instance keys for Anthropic-flavoured runtimes. The values
# are the literal strings stored in
# ``ProviderAdapterRouter._adapter_instances_by_key``; changing one
# requires updating both the router wiring and the catalogue row.
ADAPTER_KEY_ANTHROPIC_CHAT_COMPLETIONS = "anthropic_chat_completions"
ADAPTER_KEY_ANTHROPIC_MESSAGES = "anthropic_messages"
ADAPTER_KEY_ANTHROPIC_FILES = "anthropic_files"
