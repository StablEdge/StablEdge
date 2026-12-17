"""Adapter-instance keys of the optional adapter extension.

Plain strings, kept outside the provider packages so the runtime catalogue
can name them without importing those packages. The packages themselves
still define the same names in their ``constants.py``;
``tests/unit/providers/llm/test_adapter_extension.py`` keeps both in step.

A build that leaves the extension out (see
:mod:`app.providers.llm.adapter_extension`) still lists the catalogue rows
that use these keys. They never resolve there: every such row is inactive
or limited to the official distribution.
"""

from __future__ import annotations

ADAPTER_KEY_ARK_CHAT_COMPLETIONS = "ark_chat_completions"
ADAPTER_KEY_ARK_RESPONSES = "ark_responses"
ADAPTER_KEY_ARK_MESSAGES = "ark_messages"
ADAPTER_KEY_CODEX_COMPLETIONS = "codex_completions"
ADAPTER_KEY_CODEX_RESPONSES = "codex_responses"
ADAPTER_KEY_GEMINI_COMPLETIONS = "gemini_completions"
ADAPTER_KEY_TRAFFIC_RELAY_COMPLETIONS = "traffic_relay"

__all__ = [
    "ADAPTER_KEY_ARK_CHAT_COMPLETIONS",
    "ADAPTER_KEY_ARK_MESSAGES",
    "ADAPTER_KEY_ARK_RESPONSES",
    "ADAPTER_KEY_CODEX_COMPLETIONS",
    "ADAPTER_KEY_CODEX_RESPONSES",
    "ADAPTER_KEY_GEMINI_COMPLETIONS",
    "ADAPTER_KEY_TRAFFIC_RELAY_COMPLETIONS",
]
