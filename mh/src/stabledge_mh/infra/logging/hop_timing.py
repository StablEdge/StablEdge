"""Per-request stage timing for inference latency attribution.

Each stage is recorded once (first occurrence wins) as a millisecond offset from
the moment the request entered the ASGI stack, and the whole request is logged
as a single ``[HOP-TIMING]`` line so it can be joined with the DAB line on
``idempotency_key``.
"""

from __future__ import annotations

from contextvars import ContextVar
from time import perf_counter


class HopTimer:
    def __init__(
        self, started_at: float | None = None, *, correlation_id: str | None = None
    ) -> None:
        self.correlation_id = correlation_id
        self._started_at = perf_counter() if started_at is None else started_at
        self._marks: list[tuple[str, float]] = []
        self._seen: set[str] = set()

    def mark(self, stage: str) -> None:
        if stage in self._seen:
            return
        self._seen.add(stage)
        self._marks.append((stage, perf_counter()))

    def render(self) -> str:
        return (
            " ".join(f"{stage}={(at - self._started_at) * 1000:.0f}" for stage, at in self._marks)
            or "-"
        )


_current_hop_timer: ContextVar[HopTimer | None] = ContextVar("hop_timer", default=None)


def start_hop_timer(
    started_at: float | None = None, *, correlation_id: str | None = None
) -> HopTimer:
    timer = HopTimer(started_at, correlation_id=correlation_id)
    _current_hop_timer.set(timer)
    return timer


def current_hop_timer() -> HopTimer | None:
    return _current_hop_timer.get()


def mark_hop(stage: str) -> None:
    timer = _current_hop_timer.get()
    if timer is not None:
        timer.mark(stage)
