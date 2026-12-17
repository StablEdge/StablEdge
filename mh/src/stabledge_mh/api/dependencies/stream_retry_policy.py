"""Stream retry policy wiring for the text gateway composition root.

Maps the ``MESSAGES_STREAM_PREFIRST_*`` settings onto the
:class:`PrefirstRetryPolicy` injected into ``MessagesApplicationService``.
Kept out of :mod:`app.api.dependencies.text_gateway` so that module stays
focused on assembling the shared text-domain service graph.
"""

from __future__ import annotations

from stabledge_mh.application.services.messages_stream_prefirst_retry import PrefirstRetryPolicy
from stabledge_mh.config.settings import Settings


def build_prefirst_retry_policy(settings: Settings) -> PrefirstRetryPolicy:
    """
    Map the ``MESSAGES_STREAM_PREFIRST_*`` settings onto the stream retry policy.

    Sleep and jitter randomness keep their production defaults
    (``asyncio.sleep`` / a private ``random.Random``).

    :param settings: validated process settings.
    :return: policy injected into ``MessagesApplicationService``.
    """
    return PrefirstRetryPolicy(
        max_retries=settings.messages_stream_prefirst_max_retries,
        backoff_ms=tuple(settings.messages_stream_prefirst_backoff_ms),
        jitter_ratio=settings.messages_stream_prefirst_backoff_jitter_ratio,
    )


__all__ = ["build_prefirst_retry_policy"]
