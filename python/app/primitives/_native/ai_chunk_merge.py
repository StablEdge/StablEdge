"""``AIMessageChunk + AIMessageChunk`` 的合并规则（复刻 langchain_core 1.7 ``add_ai_message_chunks``）。

从 ``messages.py`` 拆出，只为控制文件行数；结果由黄金样本 ``chunk_merge.json`` 锁定。
派生自 langchain_core（MIT License, Copyright (c) LangChain, Inc.）。
"""

from __future__ import annotations

import itertools
from typing import TYPE_CHECKING, Any

from .constants import CHUNK_POSITION_LAST, LC_AUTO_PREFIX, LC_ID_PREFIX
from .merge import add_usage, merge_content, merge_dicts, merge_lists
from .message_types import UsageMetadata, tool_call_chunk

if TYPE_CHECKING:
    from .messages import AIMessageChunk


def _pick_chunk_id(ids: Any) -> str | None:
    """优先取供应商给的 id；都是自动 id 时 ``lc_run-`` 前缀优先于 ``lc_``。"""
    best_rank, chosen = -1, None
    for id_ in ids:
        if not id_:
            continue
        if not id_.startswith(LC_ID_PREFIX) and not id_.startswith(LC_AUTO_PREFIX):
            return id_
        rank = 1 if id_.startswith(LC_ID_PREFIX) else 0
        if rank > best_rank:
            best_rank, chosen = rank, id_
    return chosen


def add_ai_message_chunks(left: AIMessageChunk, *others: AIMessageChunk) -> AIMessageChunk:
    raw_chunks = merge_lists(left.tool_call_chunks, *(o.tool_call_chunks for o in others))
    chunks = [
        tool_call_chunk(name=c.get("name"), args=c.get("args"), index=c.get("index"), id=c.get("id"))
        for c in raw_chunks or []
    ]
    usage: UsageMetadata | None = None
    if left.usage_metadata or any(o.usage_metadata is not None for o in others):
        usage = left.usage_metadata
        for other in others:
            usage = add_usage(usage, other.usage_metadata)
    last = any(x.chunk_position == CHUNK_POSITION_LAST for x in (left, *others))
    return left.__class__(
        content=merge_content(left.content, *(o.content for o in others)),
        additional_kwargs=merge_dicts(left.additional_kwargs, *(o.additional_kwargs for o in others)),
        tool_call_chunks=chunks,
        response_metadata=merge_dicts(left.response_metadata, *(o.response_metadata for o in others)),
        usage_metadata=usage,
        id=_pick_chunk_id(itertools.chain([left.id], (o.id for o in others))),
        chunk_position=CHUNK_POSITION_LAST if last else None,
    )
