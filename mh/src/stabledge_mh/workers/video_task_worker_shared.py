"""Shared helpers for async video task workers."""

from __future__ import annotations

import socket
import time
import uuid
from dataclasses import dataclass

from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum


def now_ms() -> int:
    """Return current wall-clock milliseconds."""

    return int(time.time() * 1000)


def default_consumer_name() -> str:
    """Return a stable-enough consumer name for one worker process."""

    return f"{socket.gethostname()}-{uuid.uuid4().hex[:12]}"


@dataclass(frozen=True, slots=True)
class VideoTaskWorkerSettings:
    """Tunable worker settings kept local to the video task runtime."""

    worker_concurrency: int = 5
    provider_timeout_seconds: int = 900
    lock_ttl_seconds: int = 900
    hot_status_ttl_seconds: int = 86_400
    poll_block_ms: int = 5_000
    reclaim_min_idle_ms: int = 60_000
    reclaim_batch: int = 20
    provider_account_tier: str = "enterprise"
    active_slot_ttl_seconds: int = 7_200
    capacity_retry_delay_seconds: float = 10.0


@dataclass(frozen=True, slots=True)
class WorkerOutcome:
    """Result of processing one video queue message."""

    handled: bool
    status: VideoTaskStatusEnum | None
    error_code: str | None
    duration_ms: int


__all__ = [
    "VideoTaskWorkerSettings",
    "WorkerOutcome",
    "default_consumer_name",
    "now_ms",
]
