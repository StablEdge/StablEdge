"""Redis Streams-backed queue for asynchronous image jobs.

Why Streams (and not a list / pubsub):

* Streams expose first-class consumer groups (``XREADGROUP``) so
  multiple workers can share a queue without polling.
* Pending-entry list + ``XAUTOCLAIM`` lets us reliably recover a
  message dropped by a worker crash without inventing our own
  visibility / heartbeat dance.
* ``XACK`` is the explicit acknowledgement step we need so a job
  is removed from the pending list only after the worker has
  reached a terminal state in PG.

The queue intentionally publishes only the ``job_id`` (plus trace
metadata for diagnostics). The full request snapshot lives in PG
so a worker reads it from there after dequeue. Keeping the queue
payload small leaves Streams free to fan in millions of submissions
without holding gigabytes of prompt text in memory.

The Redis client is created lazily inside :class:`RedisImageJobQueue`
so this module can be imported without the ``redis`` package being
installed; that matches how :mod:`app.infra.rate_limit.redis_token_bucket`
defers its import. The composition root rejects production
deployments that have not installed ``redis>=5.0`` before this
module is reached.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Protocol

from stabledge_mh.config.constants import (
    IMAGE_JOB_QUEUE_LOGGER,
    IMAGE_JOB_STREAM_FIELD_ENQUEUED_AT_MS,
    IMAGE_JOB_STREAM_FIELD_JOB_ID,
    IMAGE_JOB_STREAM_FIELD_TRACE_ID,
)
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException

logger = logging.getLogger(IMAGE_JOB_QUEUE_LOGGER)


@dataclass(slots=True, frozen=True)
class ImageJobQueueMessage:
    """One claimed queue message.

    :ivar message_id: Streams entry id (``"$ms-$seq"``). The worker
        passes this back into :meth:`ImageJobQueue.acknowledge` once
        the job reaches a terminal state.
    :ivar job_id: hub-side ``job_id`` corresponding to a row in
        ``image_generation_job``.
    :ivar trace_id: trace identifier propagated from the submit
        request, for logging continuity across the API and worker
        processes.
    :ivar enqueued_at_ms: unix-ms timestamp the producer recorded.
        The worker uses it to compute queue-wait latency.
    """

    message_id: str
    job_id: str
    trace_id: str
    enqueued_at_ms: int


class ImageJobQueue(Protocol):
    """Producer / consumer contract for the async image job queue."""

    async def publish(
        self,
        *,
        job_id: str,
        trace_id: str,
        enqueued_at_ms: int,
    ) -> str:
        """Append one job onto the queue and return the Streams message id."""
        ...

    async def consume(
        self,
        *,
        consumer_name: str,
        block_ms: int,
        max_messages: int,
    ) -> list[ImageJobQueueMessage]:
        """Pull at most ``max_messages`` entries for ``consumer_name``.

        Blocks for ``block_ms`` milliseconds when the queue is empty
        and the consumer has no outstanding pending entries.
        """
        ...

    async def acknowledge(self, *, message_id: str) -> None:
        """Mark ``message_id`` as processed; removes it from the pending list."""
        ...

    async def reclaim(
        self,
        *,
        consumer_name: str,
        min_idle_ms: int,
        batch: int,
    ) -> list[ImageJobQueueMessage]:
        """Claim messages idle longer than ``min_idle_ms`` (worker recovery)."""
        ...

    async def ensure_consumer_group(self) -> None:
        """Create the consumer group if it does not exist (idempotent)."""
        ...


def _load_redis_module() -> Any:
    """Import ``redis.asyncio`` lazily to keep optional dependency clean."""
    try:
        import redis.asyncio as redis_asyncio  # type: ignore[import-not-found]
    except ImportError as exc:
        raise ConfigurationException(
            "image async job queue requires the 'redis' package (>=5.0). "
            "Install with `uv add redis>=5.0`."
        ) from exc
    return redis_asyncio


class RedisImageJobQueue(ImageJobQueue):
    """Redis Streams + consumer group implementation."""

    def __init__(
        self,
        *,
        redis_client: Any,
        stream: str,
        consumer_group: str,
    ) -> None:
        self._redis = redis_client
        self._stream = stream
        self._consumer_group = consumer_group
        self._consumer_group_ready = False

    @classmethod
    def from_redis_url(
        cls,
        *,
        redis_url: str,
        stream: str,
        consumer_group: str,
    ) -> RedisImageJobQueue:
        """Build a queue from a Redis URL.

        The client is created with ``decode_responses=True`` so the
        message fields below are returned as ``str`` rather than
        ``bytes``; that matches :mod:`app.infra.rate_limit.redis_token_bucket`
        and keeps the consumer code free of byte-string decoding.
        """
        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(
            redis_client=client,
            stream=stream,
            consumer_group=consumer_group,
        )

    async def ensure_consumer_group(self) -> None:
        if self._consumer_group_ready:
            return
        try:
            await self._redis.xgroup_create(
                name=self._stream,
                groupname=self._consumer_group,
                id="$",
                mkstream=True,
            )
        except Exception as exc:  # noqa: BLE001
            # ``BUSYGROUP`` means the group already exists; any other
            # error is surfaced verbatim so misconfigured Redis URLs
            # (missing CLUSTER permissions, etc.) fail fast.
            text = f"{exc.__class__.__name__}: {exc}".upper()
            if "BUSYGROUP" not in text:
                logger.error(
                    "image_job_queue ensure_consumer_group failed stream=%s group=%s error=%s",
                    self._stream,
                    self._consumer_group,
                    exc,
                )
                raise
        self._consumer_group_ready = True

    async def publish(
        self,
        *,
        job_id: str,
        trace_id: str,
        enqueued_at_ms: int,
    ) -> str:
        await self.ensure_consumer_group()
        fields = {
            IMAGE_JOB_STREAM_FIELD_JOB_ID: job_id,
            IMAGE_JOB_STREAM_FIELD_TRACE_ID: trace_id,
            IMAGE_JOB_STREAM_FIELD_ENQUEUED_AT_MS: str(enqueued_at_ms),
        }
        message_id = await self._redis.xadd(self._stream, fields)
        return _ensure_str(message_id)

    async def consume(
        self,
        *,
        consumer_name: str,
        block_ms: int,
        max_messages: int,
    ) -> list[ImageJobQueueMessage]:
        await self.ensure_consumer_group()
        raw = await self._redis.xreadgroup(
            groupname=self._consumer_group,
            consumername=consumer_name,
            streams={self._stream: ">"},
            count=max_messages,
            block=block_ms,
        )
        return list(_parse_xreadgroup_response(raw))

    async def acknowledge(self, *, message_id: str) -> None:
        await self._redis.xack(self._stream, self._consumer_group, message_id)

    async def reclaim(
        self,
        *,
        consumer_name: str,
        min_idle_ms: int,
        batch: int,
    ) -> list[ImageJobQueueMessage]:
        await self.ensure_consumer_group()
        # ``XAUTOCLAIM key group consumer min-idle-ms start-id [COUNT count]``
        # returns ``(next_start_id, [[message_id, fields...], ...])`` in the
        # python redis client. We iterate "0-0" to scan from the head.
        result = await self._redis.xautoclaim(
            name=self._stream,
            groupname=self._consumer_group,
            consumername=consumer_name,
            min_idle_time=min_idle_ms,
            start_id="0-0",
            count=batch,
        )
        entries = _xautoclaim_messages(result)
        parsed: list[ImageJobQueueMessage] = []
        for message_id, fields in entries:
            message = _build_message(message_id, fields)
            if message is not None:
                parsed.append(message)
        return parsed


def _ensure_str(value: Any) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8")
    return str(value)


def _parse_xreadgroup_response(raw: Any):
    """Project an ``XREADGROUP`` response into queue messages.

    The python redis client returns
    ``[(stream_name, [(message_id, {field: value, ...}), ...])]``;
    we only ever consume one stream so we flatten the outer list.
    """
    if not raw:
        return
    for _stream_name, entries in raw:
        for message_id, fields in entries:
            message = _build_message(_ensure_str(message_id), fields)
            if message is not None:
                yield message


def _xautoclaim_messages(result: Any) -> list[tuple[str, dict[str, Any]]]:
    """Normalise ``XAUTOCLAIM`` output into ``[(message_id, fields)]``."""
    if not result:
        return []
    # Newer client versions return (next_start_id, entries, deleted);
    # older versions returned (next_start_id, entries). Handle both.
    if len(result) == 2:
        _, entries = result
    elif len(result) == 3:
        _, entries, _deleted = result
    else:
        return []
    parsed: list[tuple[str, dict[str, Any]]] = []
    for message_id, fields in entries:
        parsed.append((_ensure_str(message_id), fields))
    return parsed


def _build_message(
    message_id: str,
    fields: Any,
) -> ImageJobQueueMessage | None:
    """Project one stream entry into :class:`ImageJobQueueMessage`.

    Returns ``None`` for malformed entries so a corrupt message
    (missing ``job_id``) does not crash the worker loop. The worker
    logs the bad entry and acknowledges it so the queue moves
    forward; the audit row remains in PG because nothing was
    started.
    """
    field_map = _coerce_field_map(fields)
    job_id = field_map.get(IMAGE_JOB_STREAM_FIELD_JOB_ID)
    if not job_id:
        logger.warning(
            "image_job_queue dropped malformed message message_id=%s fields=%s",
            message_id,
            field_map,
        )
        return None
    trace_id = field_map.get(IMAGE_JOB_STREAM_FIELD_TRACE_ID, "")
    enqueued_at_raw = field_map.get(IMAGE_JOB_STREAM_FIELD_ENQUEUED_AT_MS, "0")
    try:
        enqueued_at_ms = int(enqueued_at_raw)
    except (TypeError, ValueError):
        enqueued_at_ms = 0
    return ImageJobQueueMessage(
        message_id=message_id,
        job_id=job_id,
        trace_id=trace_id,
        enqueued_at_ms=enqueued_at_ms,
    )


def _coerce_field_map(fields: Any) -> dict[str, str]:
    """Normalise the field map to ``dict[str, str]``."""
    if isinstance(fields, dict):
        return {_ensure_str(k): _ensure_str(v) for k, v in fields.items()}
    return {}


__all__ = [
    "ImageJobQueue",
    "ImageJobQueueMessage",
    "RedisImageJobQueue",
]
