"""Rate-limiter protocol shared by the image-domain application service.

The protocol is intentionally minimal:

* one method (``acquire``) so application services do not branch on
  backend (redis vs in-memory);
* token-bucket vocabulary (``weight=`` for "how many tokens does this
  request need"), which lines up with the plan §10 rule "n images
  consume n tokens" so a single multi-image request cannot bypass the
  per-minute quota.

Implementations raise :class:`RateLimitExceededError` on insufficient
tokens; the application service translates that into
``ErrorCodeEnum.PROVIDER_RATE_LIMITED`` (HTTP 429). Configuration
errors (e.g. missing redis URL in production) are surfaced as
``ConfigurationException`` at composition time, NOT through this
interface.
"""

from __future__ import annotations

from typing import Protocol

from stabledge_mh.domain.enums.provider_enum import ProviderEnum


class RateLimitExceededError(Exception):
    """Raised when the requested ``weight`` cannot be granted right now.

    The application service catches this and re-raises a
    :class:`app.domain.exceptions.provider_exception.ProviderException`
    with ``ErrorCodeEnum.PROVIDER_RATE_LIMITED``. The message is meant
    for operator dashboards / logs; client-facing messaging is built
    by ``app/api/error_handlers.py`` from the error code alone.
    """

    def __init__(
        self,
        provider: ProviderEnum,
        weight: int,
        retry_after_seconds: float | None = None,
    ) -> None:
        self.provider = provider
        self.weight = weight
        self.retry_after_seconds = retry_after_seconds
        super().__init__(
            f"rate limit exceeded for provider={provider.value} weight={weight}"
            + (
                f" retry_after_seconds={retry_after_seconds:.3f}"
                if retry_after_seconds is not None
                else ""
            )
        )


class RateLimiter(Protocol):
    """Protocol for per-provider token-bucket rate limiters."""

    async def acquire(
        self,
        provider: ProviderEnum,
        *,
        weight: int = 1,
    ) -> None:
        """Reserve ``weight`` tokens for ``provider``.

        :param provider: image-domain provider whose quota this call
            charges against. Implementations key the bucket by
            ``provider.value``; multiple providers therefore have
            independent buckets.
        :param weight: number of tokens to consume. Must be ``>= 1``.
            For image generation this is ``command.n`` so that "one
            request that asks for 4 images" pays 4 tokens (per plan
            §10.3 "weight=command.n").
        :raises RateLimitExceededError: when fewer than ``weight``
            tokens are available right now.
        :raises ValueError: when ``weight < 1``.
        """
        ...
