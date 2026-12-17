"""Debug logging for upstream Responses API JSON bodies (non-stream)."""

from __future__ import annotations

import json
from typing import Any, Mapping

from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger


def log_upstream_responses_raw_response(
    *,
    raw: Mapping[str, Any],
    relay_context: RelayContext,
    credential: ProviderCredential,
    log_namespace: str,
) -> None:
    """
    Emit the normalized upstream JSON dict for troubleshooting non-stream Responses.

    Mirrors ``_log_upstream_messages_raw_response`` on the Anthropic Messages path.
    """
    logger = get_logger(log_namespace)
    try:
        body = json.dumps(raw, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        body = str(raw)
    logger.info(
        "upstream %s responses raw_response trace_id=%s request_id=%s "
        "model_id=%s provider_model=%s key_id=%s body=%s",
        relay_context.provider.value,
        relay_context.trace_id,
        relay_context.request_id,
        relay_context.model_id,
        relay_context.provider_model,
        credential.key_id,
        body,
    )
