"""In-memory outcome of connection tests (§3.4, contract v0.2 §5).

Kept per process only: test results are not configuration, never touch
``config.yaml`` and never change the revision. A provider / key edit drops
the stale result of what was edited.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True, slots=True)
class TestOutcome:
    """Last test of one resource.

    :ivar error: ``{"category", "message"}`` when the test failed, else ``None``.
    """

    __test__ = False  # not a pytest class despite the name

    ok: bool
    tested_at: datetime
    error: dict[str, Any] | None = None

    @property
    def tested_at_text(self) -> str:
        return self.tested_at.isoformat().replace("+00:00", "Z")


class TestResults:
    """Thread-safe store of test outcomes plus the "one test per resource" gate."""

    __test__ = False  # not a pytest class despite the name

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._providers: dict[str, TestOutcome] = {}
        self._keys: dict[tuple[str, str], TestOutcome] = {}
        self._running: set[str] = set()

    # ----- outcomes -----
    def provider(self, provider_id: str) -> TestOutcome | None:
        with self._lock:
            return self._providers.get(provider_id)

    def key(self, provider_id: str, key_ref: str) -> TestOutcome | None:
        with self._lock:
            return self._keys.get((provider_id, key_ref))

    def record_provider(self, provider_id: str, outcome: TestOutcome) -> None:
        with self._lock:
            self._providers[provider_id] = outcome

    def record_key(self, provider_id: str, key_ref: str, outcome: TestOutcome) -> None:
        with self._lock:
            self._keys[(provider_id, key_ref)] = outcome

    def forget_provider(self, provider_id: str) -> None:
        """Drop the provider's result and those of all its keys."""
        with self._lock:
            self._providers.pop(provider_id, None)
            for pair in [pair for pair in self._keys if pair[0] == provider_id]:
                del self._keys[pair]

    def forget_key(self, provider_id: str, key_ref: str) -> None:
        with self._lock:
            self._keys.pop((provider_id, key_ref), None)

    # ----- concurrency gate -----
    def try_begin(self, resource: str) -> bool:
        with self._lock:
            if resource in self._running:
                return False
            self._running.add(resource)
            return True

    def end(self, resource: str) -> None:
        with self._lock:
            self._running.discard(resource)


__all__ = ["TestOutcome", "TestResults"]
