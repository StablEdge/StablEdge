"""read 时记下的文档版本，供 update 做写前比对（接入方案 §3.3 / §4.3，接口文档 §4.1 / §5.2）。

两个版本：`content_updated_at` 是正文版本，只在正文变化时推进；`updated_at` 是对象版本，
改名、移动也会推进。正文写入只看正文版本（后端没下发 `content_updated_at` 时退回 `updated_at`），
所以对方或自己改名、移动后读记录仍然有效。

按 ``(对话, 对象)`` 记录 read 时的版本、正文和本次读到的字符区间：
- 只有同一正文版本下累积的区间覆盖了整篇正文，才算「读过全文」；区间可以来自整篇 read、
  offset 续读，也可以来自按章节 read（折算成章节在原文里的字符区间）；未覆盖的部分只含空白时也算完整。
  只读了部分章节或一段不算，避免据此整篇覆盖掉没看过的内容；
- 没有完整记录 → 未读过全文，拒绝盲写；
- 提交前再取一次元数据，正文版本与记录不一致 → 已被改动，要求重读合并。
取元数据与提交之间的窗口由请求体 `expected_updated_at`（值为 `content_updated_at`）交给后端判定。

记录只在进程内存里，sidecar 重启后需要重新 read；正文用于确认卡的修改对比。
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass
from threading import Lock
from typing import Any

from app.knowledge.constants import FIELD_CONTENT_UPDATED_AT, FIELD_UPDATED_AT, VERSION_CACHE_MAX_ENTRIES


def _text(meta: Mapping[str, Any], key: str) -> str:
    return str(meta.get(key) or "")


@dataclass(frozen=True, slots=True)
class ReadVersion:
    updated_at: str
    name: str
    content: str
    #: 正文版本；后端未下发时为空串，比对退回 `updated_at`。
    content_updated_at: str = ""

    @classmethod
    def from_meta(cls, meta: Mapping[str, Any], name: str, content: str) -> ReadVersion:
        """从 `GET /storage/{uuid}` 或写接口返回的 StorageObject 取版本（原样保留字符串）。"""
        return cls(_text(meta, FIELD_UPDATED_AT), name, content, _text(meta, FIELD_CONTENT_UPDATED_AT))

    @property
    def content_version(self) -> str:
        return self.content_updated_at or self.updated_at

    def same_content_version(self, meta: Mapping[str, Any]) -> bool:
        """元数据里的正文版本是否仍是记录时的那一版。两边都有 `content_updated_at` 才按它比。"""
        current = _text(meta, FIELD_CONTENT_UPDATED_AT)
        if current and self.content_updated_at:
            return current == self.content_updated_at
        return _text(meta, FIELD_UPDATED_AT) == self.updated_at


Span = tuple[int, int]


@dataclass(frozen=True, slots=True)
class _Entry:
    version: ReadVersion
    #: 已读区间 ``[start, end)``，按起点排序且互不相交、不相邻。
    spans: tuple[Span, ...]

    @property
    def complete(self) -> bool:
        content = self.version.content
        if not content:
            return bool(self.spans)
        if not self.spans:
            return False
        cursor = 0
        for start, end in (*self.spans, (len(content), len(content))):
            if content[cursor:start].strip():
                return False
            cursor = max(cursor, end)
        return True


def _merge(spans: tuple[Span, ...], new: Span) -> tuple[Span, ...]:
    merged: list[Span] = []
    for start, end in sorted((*spans, new)):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return tuple(merged)


class ReadVersionStore:
    """有上限的 LRU；超出上限时淘汰最久未用的记录（被淘汰的文档需要重新 read）。"""

    def __init__(self, max_entries: int = VERSION_CACHE_MAX_ENTRIES) -> None:
        self._max_entries = max_entries
        self._entries: OrderedDict[tuple[str, str], _Entry] = OrderedDict()
        self._lock = Lock()

    def _put(self, key: tuple[str, str], entry: _Entry) -> None:
        self._entries[key] = entry
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)

    def remember(self, thread_id: str, object_uuid: str, version: ReadVersion) -> None:
        """整篇已知（自己刚写入 / 已完整读过）：直接记为读过全文。"""
        key = (thread_id, object_uuid.lower())
        with self._lock:
            self._put(key, _Entry(version, ((0, len(version.content)),)))

    def record_window(self, thread_id: str, object_uuid: str, version: ReadVersion, start: int, end: int) -> None:
        """记录一次读到正文 ``[start, end)``；同一版本下与此前的区间累积，版本变化则重新开始。"""
        key = (thread_id, object_uuid.lower())
        total = len(version.content)
        start, end = max(start, 0), min(end, total)
        with self._lock:
            previous = self._entries.get(key)
            # 只看正文版本与正文：两次读之间被改名 / 移动（只推进 updated_at）不打断累积。
            same = (
                previous is not None
                and previous.version.content_version == version.content_version
                and previous.version.content == version.content
            )
            spans = previous.spans if same and previous is not None else ()
            if end > start or (total == 0 and start == 0):
                spans = _merge(spans, (start, end))
            self._put(key, _Entry(version, spans))

    def get(self, thread_id: str, object_uuid: str) -> ReadVersion | None:
        """读过全文时返回记录；未读过或只读了一部分返回 None。"""
        key = (thread_id, object_uuid.lower())
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            self._entries.move_to_end(key)
            return entry.version if entry.complete else None

    def forget(self, thread_id: str, object_uuid: str) -> None:
        with self._lock:
            self._entries.pop((thread_id, object_uuid.lower()), None)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


_STORE = ReadVersionStore()


def read_versions() -> ReadVersionStore:
    return _STORE
