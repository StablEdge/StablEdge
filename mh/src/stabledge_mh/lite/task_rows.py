"""JSON codec shared by the ``image_task`` / ``video_task`` tables of ``core.db``.

The domain rows (:class:`ImageGenerationJob`, :class:`VideoGenerationTask`)
are mutable slots dataclasses whose fields are JSON values plus a few enums.
The whole row is stored as one JSON document; the caller names the enum
fields so decoding needs no type introspection.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, fields
from enum import Enum
from typing import Any, TypeVar

T = TypeVar("T")

# Start-up sweep: no image / video task survives a restart of the core.
TASK_INTERRUPTED = "TASK_INTERRUPTED"
TASK_INTERRUPTED_MESSAGE = "the core stopped before this task finished; submit it again"


@dataclass(frozen=True, slots=True)
class TaskUsageContext:
    """Attribution of the request that submitted a task (usage ledger)."""

    conversation_id: str | None
    purpose: str | None


NO_TASK_USAGE_CONTEXT = TaskUsageContext(conversation_id=None, purpose=None)


def _jsonable(value: Any) -> Any:
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, Mapping):
        return {str(key): _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    return value


def encode_row(row: object) -> str:
    """Every dataclass field of ``row`` as a JSON object (enums by value)."""
    names = [item.name for item in fields(row)]  # type: ignore[arg-type]
    data = {name: _jsonable(getattr(row, name)) for name in names}
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"))


def decode_row(cls: type[T], text: str, enum_fields: Mapping[str, type[Enum]]) -> T:
    """Inverse of :func:`encode_row`; unknown keys (written by a newer core) are ignored."""
    data = json.loads(text)
    known = {item.name for item in fields(cls)}  # type: ignore[arg-type]
    kwargs = {key: value for key, value in data.items() if key in known}
    for name, enum_type in enum_fields.items():
        if kwargs.get(name) is not None:
            kwargs[name] = enum_type(kwargs[name])
    return cls(**kwargs)


__all__ = [
    "NO_TASK_USAGE_CONTEXT",
    "TASK_INTERRUPTED",
    "TASK_INTERRUPTED_MESSAGE",
    "TaskUsageContext",
    "decode_row",
    "encode_row",
]
