"""知识库 retrieve 动作：块级混合召回（POST /storage/documents op=retrieve，接口文档 §5.1）。

结果给模型时只留正文、出处与分数：chunk_uuid / node_uuids / source_sha256 等只适合当次使用的标识不透出，
避免模型把它们当成可长期引用的定位。降级（向量不可用退回关键词）时用一句话说明原因。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.knowledge.client import StorageClient, page_items
from app.knowledge.constants import (
    DEGRADED_REASON_TEXT,
    OP_RETRIEVE,
    RETRIEVE_MODE_HYBRID,
    RETRIEVE_MODES,
    RETRIEVE_TOP_K_DEFAULT,
    RETRIEVE_TOP_K_MAX,
    RETRIEVE_TOP_K_MIN,
)
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.validation import require_query, require_uuid

RETRIEVE_SCOPE_AMBIGUOUS = "retrieve 的 library_uuid（知识库范围）与 object_uuid（单篇范围）至多给一个"
RETRIEVE_TOP_K_INVALID = f"top_k 应为 {RETRIEVE_TOP_K_MIN}～{RETRIEVE_TOP_K_MAX} 的整数"
RETRIEVE_MODE_INVALID = f"mode 只能是 {' / '.join(RETRIEVE_MODES)}"
DEGRADED_NOTE = "向量检索不可用（{reason}），本次已降级为关键词检索，结果可能偏少；可换关键词再试或改用 search。"
DEGRADED_REASON_FALLBACK = "原因未说明"
RETRIEVE_EMPTY_HINT = (
    "没有召回结果。retrieve 只覆盖你可检索的范围（普通成员为本人个人库、所在部门库、企业库公开文档、"
    "授权给本人和本人创建的文档），可改用 search 再找。"
)
FIELD_EMBEDDING_MODEL = "embedding_model_uuid"
_CITATION_FIELDS = ("object_uuid", "object_name", "heading_path", "line_start", "line_end")


def _dump(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)


def _top_k(value: object) -> int:
    if value is None:
        return RETRIEVE_TOP_K_DEFAULT
    if isinstance(value, bool) or not isinstance(value, int) or not RETRIEVE_TOP_K_MIN <= value <= RETRIEVE_TOP_K_MAX:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, RETRIEVE_TOP_K_INVALID)
    return value


def _mode(value: object) -> str:
    mode = str(value or RETRIEVE_MODE_HYBRID)
    if mode not in RETRIEVE_MODES:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, RETRIEVE_MODE_INVALID)
    return mode


def build_retrieve_payload(args: Mapping[str, Any]) -> dict[str, Any]:
    """校验参数并组装请求体；越界或范围同时给两个时本地报错、不发请求。"""
    query = require_query(args.get("query"))
    library, target = args.get("library_uuid"), args.get("object_uuid")
    if library and target:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, RETRIEVE_SCOPE_AMBIGUOUS)
    payload: dict[str, Any] = {
        "op": OP_RETRIEVE,
        "q": query,
        "top_k": _top_k(args.get("top_k")),
        "mode": _mode(args.get("mode")),
    }
    if library:
        payload["folder_uuid"] = require_uuid(library, "library_uuid")
    if target:
        payload["object_uuid"] = require_uuid(target, "object_uuid")
    model = args.get(FIELD_EMBEDDING_MODEL)
    if model:
        payload[FIELD_EMBEDDING_MODEL] = require_uuid(model, FIELD_EMBEDDING_MODEL)
    return payload


def _citation(value: object) -> dict[str, Any]:
    citation = value if isinstance(value, Mapping) else {}
    return {key: citation.get(key) for key in _CITATION_FIELDS}


def _item(item: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "content_text": item.get("content_text"),
        "context_header": item.get("context_header"),
        "score": item.get("score"),
        "citation": _citation(item.get("citation")),
    }


def degraded_note(reason: object) -> str:
    text = DEGRADED_REASON_TEXT.get(str(reason), DEGRADED_REASON_FALLBACK)
    return DEGRADED_NOTE.format(reason=text)


async def _request(client: StorageClient, payload: Mapping[str, Any]) -> dict[str, Any]:
    """发出 retrieve；不带 embedding_model_uuid 的合法请求收到 422，只可能是服务端不认 op=retrieve。

    本地校验在组装请求体时已做完，client 只把服务端 422（HTTP 或信封 code）归为 INVALID_ARGUMENT。
    新版服务端对合法请求只在指定的向量模型不存在 / 未上架时回 422，那种情况仍报参数错误。
    """
    try:
        return await client.documents(payload)
    except KnowledgeError as error:
        unsupported = error.code == KnowledgeErrorCode.INVALID_ARGUMENT and FIELD_EMBEDDING_MODEL not in payload
        if unsupported:
            raise KnowledgeError(KnowledgeErrorCode.RETRIEVE_UNSUPPORTED) from None
        raise


async def retrieve(client: StorageClient, args: Mapping[str, Any]) -> str:
    """块级召回：每条返回正文、上下文标题、分数与出处；透出 mode_used 与降级说明。"""
    payload = build_retrieve_payload(args)
    data = await _request(client, payload)
    items = [_item(item) for item in page_items(data)]
    result: dict[str, Any] = {
        "query": payload["q"],
        "mode_used": data.get("mode_used"),
        "degraded_reason": data.get("degraded_reason"),
        "items": items,
    }
    if data.get("degraded_reason") is not None:
        result["note"] = degraded_note(data.get("degraded_reason"))
    if not items:
        result["hint"] = RETRIEVE_EMPTY_HINT
    return _dump(result)
