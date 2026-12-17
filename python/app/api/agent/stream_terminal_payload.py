"""ReAct 流收尾帧（done / error）的载荷组装。

两种收尾帧都要把本轮从 DAB 收到的版本号提示透传给 Host；error 帧另带缓存阶段与
结构指纹，供前端在失败后仍能对齐 prompt-cache 状态。两种都带本条流已注入的轮中送达清单
（``midround_deliveries``，见 ``app.agent.midround_ledger``），前端据此补写帧丢失的那几条。
事件循环本身留在 `stream_routes`。
"""

from __future__ import annotations

from typing import Any

from app.agent import midround_ledger, user_steer
from app.llm.proxy.context import (
    current_cache_epoch,
    current_context_meta,
    peek_revisions,
    peek_skill_catalog_revision,
)
from app.llm.proxy.errors import structured_error_payload


def done_extras(thread_id: str = "", stream_id: str | None = None) -> dict[str, Any]:
    """本轮任一 LLM 调用从 DAB 收到的版本号提示随 sidecar 的 done 帧透传给 Host。

    旧字段 `skill_catalog_revision` 与统一字段 `revisions: {domain: int}` 各自有值才带；
    同时关闭插话收件箱，带上没被看到的插话 id 与本条流的轮中送达清单。
    """
    extras: dict[str, Any] = {}
    revision = peek_skill_catalog_revision()
    if revision:
        extras["skill_catalog_revision"] = revision
    revisions = peek_revisions()
    if revisions:
        extras["revisions"] = revisions
    return {
        **extras,
        **user_steer.done_fields(thread_id, stream_id),
        **midround_ledger.terminal_fields(thread_id, stream_id),
    }


def error_payload(exc: Exception, stream_id: str | None, thread_id: str = "") -> dict[str, Any]:
    """error 帧载荷：结构化错误 + 缓存阶段与指纹；有版本号提示、轮中送达时一并带上。

    sidecar 本地异常自己声明了 ``retryable``（如 ``CacheBoundaryPersistError``）就原样带上，前端据此决定能否重试。
    """
    payload = structured_error_payload(exc)
    retryable = getattr(exc, "retryable", None)
    if isinstance(retryable, bool) and "retryable" not in payload:
        payload["retryable"] = retryable
    context_meta = current_context_meta.get() or {}
    payload.update(
        {
            "stream_id": stream_id or "",
            "cache_epoch": max(1, int(current_cache_epoch.get() or 1)),
            "structure_fingerprint": str(context_meta.get("structure_fingerprint") or ""),
            "history_prefix_fingerprint": str(context_meta.get("history_prefix_fingerprint") or ""),
        }
    )
    if revisions := peek_revisions():
        payload["revisions"] = revisions
    payload.update(midround_ledger.terminal_fields(thread_id, stream_id))
    return payload
