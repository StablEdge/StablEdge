"""`conversation` search / get 结果交给模型前的整理。

* search：Host 在响应顶层给出 `same_title`（命中标题在可见对话里重名时，同名的全部可见对话）。
  这里把它并到每条重名的 hit 上：同名个数、本条的项目名与最后活跃时间、其余同名对话，
  模型不必自己对照顶层数组。数据模型里没有「停用 / 归档」状态，不标。
* 失败（search / get / status 共用 [`describe_recall_error`]）：一律输出 `<前缀>: <CODE>: <原因>`，
  冒号后不会是空的（046 故障：httpx 读超时的异常文本是空串，旧做法只剩 `conversation_get failed: `）。
  Host 错误体的 `{code, message}` 原样带出；短码解析失败时再附完整的 `candidates`。
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

import httpx

from app.tools.conversation_constants import (
    RECALL_ERROR_TEXT_MAX_CHARS,
    RECALL_GATEWAY_FAILED,
    RECALL_GATEWAY_TIMEOUT,
    RECALL_GATEWAY_TIMEOUT_SECONDS,
    RECALL_GATEWAY_UNAVAILABLE,
    RECALL_UNEXPECTED_ERROR,
)

#: search / get 失败结果的前缀（status 的前缀在 `conversation_status.py`）。
SEARCH_ERROR_PREFIX = "conversation_search failed"
GET_ERROR_PREFIX = "conversation_get failed"
#: Host search 响应顶层的同名分组字段；与 `routes/recall.rs::conversation_search` 一致。
SAME_TITLE_FIELD = "same_title"
#: 并到 hit 上的同名标注字段。
HIT_SAME_TITLE_FIELD = "same_title"
#: Host 短码解析失败时错误体里的候选字段；与 `routes/recall.rs::thread_ref_error` 一致。
CANDIDATES_FIELD = "candidates"
#: 毫秒时间戳换算。
_MS_PER_SECOND = 1000


def _iso(ms: object) -> str:
    if not isinstance(ms, int) or isinstance(ms, bool):
        return ""
    return datetime.fromtimestamp(ms / _MS_PER_SECOND, tz=UTC).isoformat(timespec="seconds")


def _thread_view(thread: dict[str, Any], hit_ids: set[str]) -> dict[str, Any]:
    return {
        "thread_id": thread.get("thread_id"),
        "workspace_uuid": thread.get("workspace_uuid"),
        "workspace_name": thread.get("workspace_name"),
        "updated_at": thread.get("updated_at"),
        "last_active_at": _iso(thread.get("updated_at")),
        "in_hits": thread.get("thread_id") in hit_ids,
    }


def annotate_same_titles(result: dict[str, Any]) -> dict[str, Any]:
    """把顶层 `same_title` 并到每条重名的 hit 上；没有重名时原样返回。"""
    groups = result.get(SAME_TITLE_FIELD)
    hits = result.get("hits")
    if not isinstance(groups, list) or not isinstance(hits, list):
        return result
    by_title = {group.get("title"): group for group in groups if isinstance(group, dict)}
    hit_ids = {str(hit.get("thread_id")) for hit in hits if isinstance(hit, dict)}
    annotated = []
    for hit in hits:
        group = by_title.get(hit.get("title")) if isinstance(hit, dict) else None
        if group is None:
            annotated.append(hit)
            continue
        threads = [thread for thread in group.get("threads", []) if isinstance(thread, dict)]
        own = next((thread for thread in threads if thread.get("thread_id") == hit.get("thread_id")), {})
        annotated.append(
            {
                **hit,
                HIT_SAME_TITLE_FIELD: {
                    "count": group.get("total"),
                    "workspace_name": own.get("workspace_name"),
                    "last_active_at": _iso(hit.get("updated_at")),
                    "others": [
                        _thread_view(thread, hit_ids)
                        for thread in threads
                        if thread.get("thread_id") != hit.get("thread_id")
                    ],
                },
            }
        )
    rest = {key: value for key, value in result.items() if key != SAME_TITLE_FIELD}
    return {**rest, "hits": annotated}


def _http_error_reason(error: httpx.HTTPStatusError) -> str:
    response = error.response
    try:
        body = response.json()
    except ValueError:
        body = None
    if isinstance(body, dict) and body.get("code"):
        reason = f"{body.get('code')}: {body.get('message') or 'no message'}"
        if body.get(CANDIDATES_FIELD):
            reason += f"\ncandidates: {json.dumps(body[CANDIDATES_FIELD], ensure_ascii=False)}"
        return reason
    text = response.text.strip()[:RECALL_ERROR_TEXT_MAX_CHARS] or response.reason_phrase
    return f"{RECALL_GATEWAY_FAILED}: HTTP {response.status_code}: {text}"


def describe_recall_error(prefix: str, error: BaseException) -> str:
    """`<prefix>: <CODE>: <原因>`；任何异常都不会得到空原因。"""
    if isinstance(error, httpx.HTTPStatusError):
        return f"{prefix}: {_http_error_reason(error)}"
    if isinstance(error, httpx.TimeoutException):
        return (
            f"{prefix}: {RECALL_GATEWAY_TIMEOUT}: Host did not answer within "
            f"{RECALL_GATEWAY_TIMEOUT_SECONDS:g}s ({type(error).__name__}); the database may be busy. "
            "Retry later or read a narrower range"
        )
    if isinstance(error, httpx.TransportError):
        detail = str(error) or type(error).__name__
        return f"{prefix}: {RECALL_GATEWAY_UNAVAILABLE}: {detail}"
    detail = str(error).strip()
    if not detail:
        return f"{prefix}: {RECALL_UNEXPECTED_ERROR}: {type(error).__name__}"
    return f"{prefix}: {detail}"


def describe_get_error(error: BaseException) -> str:
    """`conversation_get failed: …`，见 [`describe_recall_error`]。"""
    return describe_recall_error(GET_ERROR_PREFIX, error)
