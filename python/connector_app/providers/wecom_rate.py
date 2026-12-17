"""Per-conversation sliding-window send budget (WeCom: 30 frames / minute / conversation).

The limit is shared by replies, pushes and stream refreshes, and going over it gets frames
refused server-side. Counting locally lets the adapter decide *which* frame to drop: an
in-progress stream frame can be skipped at no cost (the next one carries the same text and
more), while the final frame must not be — so partial frames leave a reserve untouched.
"""

import time
from collections import deque
from collections.abc import Callable

from connector_app.providers.wecom_constants import RATE_PER_PEER, RATE_RESERVED_FOR_FINAL, RATE_WINDOW_S

Clock = Callable[[], float]


class PeerRateLimiter:
    def __init__(
        self,
        *,
        limit: int = RATE_PER_PEER,
        window_s: float = RATE_WINDOW_S,
        reserve: int = RATE_RESERVED_FOR_FINAL,
        clock: Clock = time.monotonic,
    ) -> None:
        self._limit = limit
        self._window = window_s
        self._reserve = reserve
        self._clock = clock
        self._sent: dict[str, deque[float]] = {}

    def try_acquire(self, peer_id: str, *, partial: bool = False) -> bool:
        """Take one slot for ``peer_id``; ``False`` when the window is full for this kind of frame."""
        now = self._clock()
        stamps = self._sent.setdefault(peer_id, deque())
        while stamps and now - stamps[0] >= self._window:
            stamps.popleft()
        ceiling = self._limit - self._reserve if partial else self._limit
        if len(stamps) >= ceiling:
            return False
        stamps.append(now)
        return True

    def release(self, peer_id: str) -> None:
        """Give back the newest slot: the frame never left (no socket), so it cost nothing."""
        stamps = self._sent.get(peer_id)
        if stamps:
            stamps.pop()
