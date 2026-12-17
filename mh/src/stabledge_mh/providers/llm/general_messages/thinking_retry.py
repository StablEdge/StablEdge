"""Single retry without reasoning history when Simpletest rejects a thinking signature.

Signed ``thinking`` blocks pass the pre-flight sanitizer, but the relay still
returns 400 when the signature was issued for another Claude model. The
gateway cannot validate signatures locally, so it retries once with every
reasoning block removed — mirroring the official Anthropic adapter.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.anthropic.thinking_history import (
    is_thinking_signature_rejection,
    strip_thinking_history,
)

from .constants import BODY_KEY_MESSAGES

logger = get_logger("model_hub.general_messages")

_STATUS_BAD_REQUEST = 400


def thinking_signature_retry_body(
    body: dict[str, Any],
    *,
    status_code: int,
    error_body: bytes,
    relay_context: RelayContext,
    stream: bool,
) -> dict[str, Any] | None:
    """Return a reasoning-free copy of ``body``, or ``None`` when no retry applies."""
    if relay_context.provider is not ProviderEnum.SIMPLETEST_MESSAGES:
        return None
    if status_code != _STATUS_BAD_REQUEST:
        return None
    detail = error_body.decode("utf-8", errors="replace")
    if not is_thinking_signature_rejection(detail):
        return None
    messages = body.get(BODY_KEY_MESSAGES)
    if not isinstance(messages, list):
        return None
    stripped = strip_thinking_history(messages)
    if stripped == messages:
        return None
    logger.warning(
        "[THINKING-TRACE] simpletest rejected replayed thinking signature; retrying "
        "without reasoning blocks model=%s stream=%s trace_id=%s request_id=%s "
        "upstream_error=%.500s",
        relay_context.provider_model,
        stream,
        relay_context.trace_id,
        relay_context.request_id,
        detail,
    )
    return {**body, BODY_KEY_MESSAGES: stripped}


__all__ = ["thinking_signature_retry_body"]
