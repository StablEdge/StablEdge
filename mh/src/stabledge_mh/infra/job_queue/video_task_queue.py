"""Queue contract for asynchronous video generation tasks."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Protocol

from stabledge_mh.config.constants import (
    VIDEO_TASK_QUEUE_LOGGER,
    VIDEO_TASK_STREAM_FIELD_ENQUEUED_AT_MS,
    VIDEO_TASK_STREAM_FIELD_REQUEST_ID,
    VIDEO_TASK_STREAM_FIELD_TASK_ID,
    VIDEO_TASK_STREAM_FIELD_TRACE_ID,
)
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException

logger = logging.getLogger(VIDEO_TASK_QUEUE_LOGGER)


@dataclass(slots=True, frozen=True)
class VideoTaskQueueMessage:
    """One claimed video task queue message."""

    message_id: str
    task_id: str
    trace_id: str
    request_id: str
    enqueued_at_ms: int


class VideoTaskQueue(Protocol):
    """Producer / consumer contract for the async video task queue."""

    async def publish(
        self,
        *,
        task_id: str,
        trace_id: str,
        request_id: str,
        enqueued_at_ms: int,
    ) -> str:
        """Append one task onto the queue and return a message id."""
        ...

    async def consume(
        self,
        *,
        consumer_name: str,
        block_ms: int,
        max_messages: int,
    ) -> list[VideoTaskQueueMessage]:
        """Pull at most ``max_messages`` entries for ``consumer_name``."""
        ...

    async def acknowledge(self, *, message_id: str) -> None:
        """Mark ``message_id`` as processed."""
        ...

    async def reclaim(
        self,
        *,
        consumer_name: str,
        min_idle_ms: int,
        batch: int,
    ) -> list[VideoTaskQueueMessage]:
        """Claim messages idle longer than ``min_idle_ms``."""
        ...

    async def ensure_consumer_group(self) -> None:
        """Create or verify the backing consumer group."""
        ...


def _load_redis_module() -> Any:
    try:
        import redis.asyncio as redis_asyncio  # type: ignore[import-not-found]
    except ImportError as exc:
        raise ConfigurationException(
            "video async task queue requires the 'redis' package (>=5.0). "
            "Install with `uv add redis>=5.0`."
        ) from exc
    return redis_asyncio


class RedisVideoTaskQueue(VideoTaskQueue):
    """Redis Streams + consumer group implementation for video tasks."""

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
    ) -> "RedisVideoTaskQueue":
        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client, stream=stream, consumer_group=consumer_group)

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
            text = f"{exc.__class__.__name__}: {exc}".upper()
            if "BUSYGROUP" not in text:
                logger.error(
                    "video_task_queue ensure_consumer_group failed stream=%s group=%s error=%s",
                    self._stream,
                    self._consumer_group,
                    exc,
                )
                raise
        self._consumer_group_ready = True

    async def publish(
        self,
        *,
        task_id: str,
        trace_id: str,
        request_id: str,
        enqueued_at_ms: int,
    ) -> str:
        await self.ensure_consumer_group()
        fields = {
            VIDEO_TASK_STREAM_FIELD_TASK_ID: task_id,
            VIDEO_TASK_STREAM_FIELD_TRACE_ID: trace_id,
            VIDEO_TASK_STREAM_FIELD_REQUEST_ID: request_id,
            VIDEO_TASK_STREAM_FIELD_ENQUEUED_AT_MS: str(enqueued_at_ms),
        }
        message_id = await self._redis.xadd(self._stream, fields)
        return _ensure_str(message_id)

    async def consume(
        self,
        *,
        consumer_name: str,
        block_ms: int,
        max_messages: int,
    ) -> list[VideoTaskQueueMessage]:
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
    ) -> list[VideoTaskQueueMessage]:
        await self.ensure_consumer_group()
        result = await self._redis.xautoclaim(
            name=self._stream,
            groupname=self._consumer_group,
            consumername=consumer_name,
            min_idle_time=min_idle_ms,
            start_id="0-0",
            count=batch,
        )
        parsed: list[VideoTaskQueueMessage] = []
        for message_id, fields in _xautoclaim_messages(result):
            message = _build_message(message_id, fields)
            if message is not None:
                parsed.append(message)
        return parsed


def _ensure_str(value: Any) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8")
    return str(value)


def _parse_xreadgroup_response(raw: Any):
    if not raw:
        return
    for _stream_name, entries in raw:
        for message_id, fields in entries:
            message = _build_message(_ensure_str(message_id), fields)
            if message is not None:
                yield message


def _xautoclaim_messages(result: Any) -> list[tuple[str, dict[str, Any]]]:
    if not result:
        return []
    if len(result) == 2:
        _, entries = result
    elif len(result) == 3:
        _, entries, _deleted = result
    else:
        return []
    return [(_ensure_str(message_id), fields) for message_id, fields in entries]


def _build_message(message_id: str, fields: Any) -> VideoTaskQueueMessage | None:
    field_map = _coerce_field_map(fields)
    task_id = field_map.get(VIDEO_TASK_STREAM_FIELD_TASK_ID)
    if not task_id:
        logger.warning(
            "video_task_queue dropped malformed message message_id=%s fields=%s",
            message_id,
            field_map,
        )
        return None
    enqueued_at_raw = field_map.get(VIDEO_TASK_STREAM_FIELD_ENQUEUED_AT_MS, "0")
    try:
        enqueued_at_ms = int(enqueued_at_raw)
    except (TypeError, ValueError):
        enqueued_at_ms = 0
    return VideoTaskQueueMessage(
        message_id=message_id,
        task_id=task_id,
        trace_id=field_map.get(VIDEO_TASK_STREAM_FIELD_TRACE_ID, ""),
        request_id=field_map.get(VIDEO_TASK_STREAM_FIELD_REQUEST_ID, ""),
        enqueued_at_ms=enqueued_at_ms,
    )


def _coerce_field_map(fields: Any) -> dict[str, str]:
    if isinstance(fields, dict):
        return {_ensure_str(k): _ensure_str(v) for k, v in fields.items()}
    return {}


__all__ = ["RedisVideoTaskQueue", "VideoTaskQueue", "VideoTaskQueueMessage"]
