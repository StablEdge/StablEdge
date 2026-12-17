"""Asynchronous image-job infrastructure (Redis Streams + auxiliary keys).

This package wraps every Redis interaction used by the async image
job surface: the queue itself (Redis Streams + consumer group), the
hot status hash, the per-job lock, the cancel flag, and the
idempotency key. Each concern is a focused module exposing a
narrow protocol so the application service and the worker stay
ignorant of Redis specifics.

The composition root (``app.api.dependencies.image_job_runtime``)
wires concrete implementations; tests substitute fakes through the
same protocol shape.
"""

from stabledge_mh.infra.job_queue.image_job_cancel_store import (
    ImageJobCancelStore,
    RedisImageJobCancelStore,
)
from stabledge_mh.infra.job_queue.image_job_idempotency_store import (
    ImageJobIdempotencyStore,
    RedisImageJobIdempotencyStore,
)
from stabledge_mh.infra.job_queue.image_job_lock import (
    ImageJobLock,
    ImageJobLockHandle,
    RedisImageJobLock,
)
from stabledge_mh.infra.job_queue.image_job_queue import (
    ImageJobQueue,
    ImageJobQueueMessage,
    RedisImageJobQueue,
)
from stabledge_mh.infra.job_queue.image_job_status_store import (
    ImageJobHotStatus,
    ImageJobStatusStore,
    RedisImageJobStatusStore,
)
from stabledge_mh.infra.job_queue.video_task_cancel_store import (
    RedisVideoTaskCancelStore,
    VideoTaskCancelStore,
)
from stabledge_mh.infra.job_queue.video_task_capacity_store import (
    InMemoryVideoTaskCapacityStore,
    RedisVideoTaskCapacityStore,
    VideoTaskCapacityStore,
)
from stabledge_mh.infra.job_queue.video_task_idempotency_store import (
    RedisVideoTaskIdempotencyStore,
    VideoTaskIdempotencyStore,
)
from stabledge_mh.infra.job_queue.video_task_lock import (
    RedisVideoTaskLock,
    VideoTaskLock,
    VideoTaskLockHandle,
)
from stabledge_mh.infra.job_queue.video_task_queue import (
    RedisVideoTaskQueue,
    VideoTaskQueue,
    VideoTaskQueueMessage,
)
from stabledge_mh.infra.job_queue.video_task_status_store import (
    RedisVideoTaskStatusStore,
    VideoTaskHotStatus,
    VideoTaskStatusStore,
)

__all__ = [
    "ImageJobCancelStore",
    "ImageJobHotStatus",
    "ImageJobIdempotencyStore",
    "ImageJobLock",
    "ImageJobLockHandle",
    "ImageJobQueue",
    "ImageJobQueueMessage",
    "ImageJobStatusStore",
    "RedisImageJobCancelStore",
    "RedisImageJobIdempotencyStore",
    "RedisImageJobLock",
    "RedisImageJobQueue",
    "RedisImageJobStatusStore",
    "RedisVideoTaskCancelStore",
    "RedisVideoTaskCapacityStore",
    "RedisVideoTaskIdempotencyStore",
    "RedisVideoTaskLock",
    "RedisVideoTaskQueue",
    "RedisVideoTaskStatusStore",
    "VideoTaskCancelStore",
    "VideoTaskCapacityStore",
    "VideoTaskHotStatus",
    "VideoTaskIdempotencyStore",
    "VideoTaskLock",
    "VideoTaskLockHandle",
    "VideoTaskQueue",
    "VideoTaskQueueMessage",
    "VideoTaskStatusStore",
    "InMemoryVideoTaskCapacityStore",
]
