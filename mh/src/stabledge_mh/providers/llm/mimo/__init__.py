"""Xiaomi MiMo provider wiring.

MiMo has no dedicated adapter classes: ``/v1/chat/completions`` and
``/v1/responses`` reuse the OpenAI adapters, and ``/v1/messages`` reuses
``GeneralMessagesAdapter`` with :data:`endpoint.MIMO_MESSAGES_ENDPOINT_PROFILE`
(native Anthropic Messages compatible endpoint).

This package ``__init__`` stays import-light on purpose: the runtime catalog
imports :mod:`.constants`, so it must not pull adapter modules in.
"""
