"""Internal sub-channel vocabulary for the Provider Runtime Catalog.

Why this enum exists separately from :class:`RouteCapabilityEnum`
=================================================================

:class:`app.domain.enums.route_capability_enum.RouteCapabilityEnum`
is the **locked** vocabulary that names public HTTP routes
(``/v1/chat/completions`` / ``/v1/responses`` / ``/v1/messages`` /
``/v1/files``). Every value there corresponds 1:1 to a route the
gateway exposes to clients.

The runtime catalogue's ``adapter_keys`` mapping needs one extra
distinction the public route vocabulary deliberately does not carry:
which *adapter family* serves the ``/v1/messages`` traffic for a given
runtime. Today there are two answers:

* native Anthropic-shaped ``BaseMessagesAdapter`` (Anthropic, ARK, …)
* OpenAI-Chat-only vendors that bridge ``/v1/messages`` through the
  ``general_completions`` paradigm (DeepSeek, Moonshot, Qwen, Z.ai)
  via a ``BaseLlmAdapter``.

Mixing this dispatch-internal distinction back into
``RouteCapabilityEnum`` would (a) break the "vocabulary is locked"
invariant documented on that enum, and (b) leak an internal dispatch
detail (``messages_unified``) into the public route surface where it
has no meaning. So this enum sits next to the catalogue as the
*adapter-keys* vocabulary while ``RouteCapabilityEnum`` continues to
own the *endpoints* vocabulary.

Coverage relationship
=====================

Each :class:`RouteCapabilityEnum` value is "covered" by one or more
adapter channels. ``MESSAGES`` is the only capability with multiple
covering channels today; everything else is 1:1.

* ``CHAT_COMPLETIONS`` ← ``CHAT_COMPLETIONS``
* ``RESPONSES``        ← ``RESPONSES``
* ``MESSAGES``         ← ``MESSAGES`` *or* ``MESSAGES_UNIFIED``
* ``FILES``            ← ``FILES``

The catalogue's self-validator
(:func:`provider_runtime_catalog._validate_catalog`) enforces that
every active runtime declares exactly one covering channel per
capability listed in its ``endpoints``.
"""

from __future__ import annotations

from enum import Enum

from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum


class RuntimeAdapterChannel(str, Enum):
    """Adapter-family identifier for ``ProviderRuntimeSpec.adapter_keys``."""

    CHAT_COMPLETIONS = "chat_completions"
    RESPONSES = "responses"
    MESSAGES = "messages"
    MESSAGES_UNIFIED = "messages_unified"
    FILES = "files"


# Static mapping declaring which RouteCapabilityEnum each channel can
# serve. Used by the catalogue validator and the runtime-aware router
# so the coverage relationship has exactly one declaration site.
RUNTIME_CHANNEL_CAPABILITY: dict[RuntimeAdapterChannel, RouteCapabilityEnum] = {
    RuntimeAdapterChannel.CHAT_COMPLETIONS: RouteCapabilityEnum.CHAT_COMPLETIONS,
    RuntimeAdapterChannel.RESPONSES: RouteCapabilityEnum.RESPONSES,
    RuntimeAdapterChannel.MESSAGES: RouteCapabilityEnum.MESSAGES,
    RuntimeAdapterChannel.MESSAGES_UNIFIED: RouteCapabilityEnum.MESSAGES,
    RuntimeAdapterChannel.FILES: RouteCapabilityEnum.FILES,
}


def channels_covering(capability: RouteCapabilityEnum) -> tuple[RuntimeAdapterChannel, ...]:
    """Return every channel that satisfies ``capability``.

    Reverse view of :data:`RUNTIME_CHANNEL_CAPABILITY`. Order is
    derived from enum definition order so consumers iterate
    deterministically.
    """
    return tuple(
        channel for channel, covered in RUNTIME_CHANNEL_CAPABILITY.items() if covered == capability
    )
