"""Process-local cooldown for credentials whose upstream quota is exhausted.

When an upstream says a key's quota / balance is spent
(``ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED``), retrying that key first on the
next request only burns latency. The application layer marks the key here and
:class:`app.services.api_key_selector.ApiKeySelector` moves cooling keys to the
**end** of the candidate list for ``UPSTREAM_QUOTA_KEY_COOLDOWN_SECONDS``.

Design limits (intentional for the hotfix):

* keys are only re-ordered, never removed -- a pool whose every key cools
  still returns all keys, so a recharged account recovers without a restart;
* state lives in this process only (no Redis): each uvicorn instance keeps its
  own view and a restart clears it;
* ``cooldown_seconds == 0`` disables marking and re-ordering entirely.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Sequence
from typing import TypeVar

from stabledge_mh.config.constants import UPSTREAM_QUOTA_DEFAULT_KEY_COOLDOWN_SECONDS
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.infra.logging.logger import get_logger

logger = get_logger("model_hub.services.upstream_quota_key_cooldown")

CredentialT = TypeVar("CredentialT", bound=ProviderCredential)


class UpstreamQuotaKeyCooldown:
    """In-memory ``key_id -> cooling-until`` table with an injectable clock."""

    def __init__(
        self,
        cooldown_seconds: float,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """
        :param cooldown_seconds: how long a marked key stays deprioritised;
            ``<= 0`` disables the cooldown.
        :param clock: monotonic seconds source (tests inject a fake clock).
        """
        self._cooldown_seconds = max(float(cooldown_seconds), 0.0)
        self._clock = clock
        self._until_by_key_id: dict[str, float] = {}
        self._lock = threading.Lock()

    @property
    def enabled(self) -> bool:
        """Whether marking has any effect."""
        return self._cooldown_seconds > 0

    @property
    def cooldown_seconds(self) -> float:
        """Configured cooldown length in seconds."""
        return self._cooldown_seconds

    def mark(self, key_id: str | None) -> None:
        """Start (or restart) the cooldown of ``key_id``; no-op when disabled."""
        if not self.enabled or not key_id:
            return
        with self._lock:
            self._until_by_key_id[key_id] = self._clock() + self._cooldown_seconds

    def is_cooling(self, key_id: str | None) -> bool:
        """Whether ``key_id`` is still inside its cooldown window (expired entries drop)."""
        if not self.enabled or not key_id:
            return False
        with self._lock:
            until = self._until_by_key_id.get(key_id)
            if until is None:
                return False
            if self._clock() >= until:
                del self._until_by_key_id[key_id]
                return False
            return True

    def deprioritize(self, credentials: Sequence[CredentialT]) -> list[CredentialT]:
        """Stable re-order: non-cooling keys first, cooling keys last (none removed)."""
        ordered = list(credentials)
        if not self.enabled or not ordered:
            return ordered
        cooling_flags = [self.is_cooling(getattr(item, "key_id", None)) for item in ordered]
        if not any(cooling_flags):
            return ordered
        ready = [item for item, flag in zip(ordered, cooling_flags, strict=True) if not flag]
        cooling = [item for item, flag in zip(ordered, cooling_flags, strict=True) if flag]
        return ready + cooling

    def clear(self) -> None:
        """Forget every cooldown (tests)."""
        with self._lock:
            self._until_by_key_id.clear()


_singleton: UpstreamQuotaKeyCooldown | None = None
_singleton_lock = threading.Lock()


def _configured_cooldown_seconds() -> float:
    """``UPSTREAM_QUOTA_KEY_COOLDOWN_SECONDS`` or the in-code default."""
    try:
        from stabledge_mh.config.settings import get_settings

        return float(get_settings().upstream_quota_key_cooldown_seconds)
    except Exception as exc:  # noqa: BLE001 - key selection must not crash on config
        logger.warning(
            "upstream quota key cooldown falls back to default err_type=%s err=%s",
            type(exc).__name__,
            exc,
        )
        return UPSTREAM_QUOTA_DEFAULT_KEY_COOLDOWN_SECONDS


def get_upstream_quota_key_cooldown() -> UpstreamQuotaKeyCooldown:
    """Process-wide cooldown table (built lazily from settings)."""
    global _singleton
    if _singleton is None:
        with _singleton_lock:
            if _singleton is None:
                _singleton = UpstreamQuotaKeyCooldown(_configured_cooldown_seconds())
    return _singleton


def set_upstream_quota_key_cooldown(instance: UpstreamQuotaKeyCooldown | None) -> None:
    """Replace the process-wide table; ``None`` rebuilds it from settings on next use."""
    global _singleton
    with _singleton_lock:
        _singleton = instance


__all__ = [
    "UpstreamQuotaKeyCooldown",
    "get_upstream_quota_key_cooldown",
    "set_upstream_quota_key_cooldown",
]
