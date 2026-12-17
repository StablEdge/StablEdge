import json
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.runtime.context import current_thread_id
from app.tools.conversation_constants import SHORT_THREAD_ID_MIN_CHARS, THREAD_ID_AMBIGUOUS
from app.tools.conversation_tools import conversation

TWIN_A = "thread-77aa88bb11112222333344445555aaaa"
TWIN_B = "thread-77aa88bb99998888777766665555bbbb"
UPDATED_A = 1_700_000_000_000
UPDATED_B = 1_800_000_000_000


def _hit(thread_id: str, title: str, updated_at: int) -> dict:
    return {
        "schema_version": 1,
        "thread_id": thread_id,
        "title": title,
        "updated_at": updated_at,
        "workspace_uuid": "ws-1",
        "segment_id": "s",
        "role": "user",
        "snippet": "x",
    }


SEARCH_RESULT = {
    "hits": [_hit(TWIN_A, "同名对话", UPDATED_A), _hit("thread-solo", "唯一", UPDATED_A)],
    "indexing": False,
    "same_title": [
        {
            "title": "同名对话",
            "total": 2,
            "threads": [
                {
                    "thread_id": TWIN_A,
                    "title": "同名对话",
                    "workspace_uuid": "ws-1",
                    "workspace_name": "主项目",
                    "updated_at": UPDATED_A,
                },
                {
                    "thread_id": TWIN_B,
                    "title": "同名对话",
                    "workspace_uuid": None,
                    "workspace_name": None,
                    "updated_at": UPDATED_B,
                },
            ],
        }
    ],
}


async def _search(result: dict) -> dict:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.conversation_search = AsyncMock(return_value=result)
        text = await conversation.ainvoke({"action": "search", "query": "同名"})
    return json.loads(text)


@pytest.mark.asyncio
async def test_search_marks_namesakes_on_each_hit() -> None:
    result = await _search(SEARCH_RESULT)
    assert "same_title" not in result, "顶层分组并进 hit 后不再单列"
    duplicate, solo = result["hits"]
    mark = duplicate["same_title"]
    assert mark["count"] == 2
    assert mark["workspace_name"] == "主项目"
    assert mark["last_active_at"].startswith("2023-11-14")
    assert [other["thread_id"] for other in mark["others"]] == [TWIN_B]
    assert mark["others"][0]["in_hits"] is False, "未出现在命中里的同名对话也要列出"
    assert mark["others"][0]["workspace_uuid"] is None
    assert mark["others"][0]["last_active_at"].startswith("2027-01-15")
    assert "same_title" not in solo


@pytest.mark.asyncio
async def test_search_without_namesakes_is_unchanged() -> None:
    plain = {"hits": [_hit("thread-solo", "唯一", UPDATED_A)], "indexing": False}
    assert await _search(plain) == plain


def _http_error(status: int, body: dict) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://gateway/secure/recall/conversation/get")
    response = httpx.Response(status, json=body, request=request)
    return httpx.HTTPStatusError("truncated", request=request, response=response)


async def _get_failing(error: Exception) -> str:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.conversation_get = AsyncMock(side_effect=error)
        return await conversation.ainvoke({"action": "get", "thread_id": "77aa88bb"})


@pytest.mark.asyncio
async def test_get_ambiguous_prefix_surfaces_full_candidates() -> None:
    candidates = [{"thread_id": TWIN_B, "title": "同名对话", "workspace_name": None, "updated_at": UPDATED_B}]
    text = await _get_failing(
        _http_error(409, {"code": THREAD_ID_AMBIGUOUS, "message": "2 visible", "candidates": candidates})
    )
    assert text.startswith(f"conversation_get failed: {THREAD_ID_AMBIGUOUS}: 2 visible")
    assert TWIN_B in text


@pytest.mark.asyncio
async def test_get_errors_without_candidates_keep_legacy_text() -> None:
    text = await _get_failing(RuntimeError("CONVERSATION_NOT_VISIBLE: thread is not visible"))
    assert text == "conversation_get failed: CONVERSATION_NOT_VISIBLE: thread is not visible"


@pytest.mark.asyncio
async def test_get_forwards_short_id_and_returns_resolution() -> None:
    page = {"thread_id": TWIN_A, "resolved_thread_id": TWIN_A, "resolved_title": "同名对话", "segments": []}
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.conversation_get = AsyncMock(return_value=page)
        text = await conversation.ainvoke({"action": "get", "thread_id": " 77aa88bb1111 ", "limit": 5})
    assert factory.return_value.conversation_get.await_args.args[0]["thread_id"] == "77aa88bb1111"
    assert json.loads(text)["resolved_thread_id"] == TWIN_A


@pytest.mark.asyncio
async def test_send_forwards_short_id_and_passes_ambiguity_through() -> None:
    rejected = {
        "ok": False,
        "error": {"code": THREAD_ID_AMBIGUOUS, "message": "x", "candidates": [{"thread_id": TWIN_A}]},
    }
    token = current_thread_id.set("thread-a")
    try:
        with patch("app.tools.conversation_tools._proxy") as factory:
            factory.return_value.peer_send = AsyncMock(return_value=rejected)
            text = await conversation.ainvoke({"action": "send", "thread_id": "77aa88bb", "message": "hi"})
    finally:
        current_thread_id.reset(token)
    assert factory.return_value.peer_send.await_args.args[0]["to_thread_id"] == "77aa88bb"
    assert json.loads(text)["error"]["candidates"][0]["thread_id"] == TWIN_A


def test_description_documents_short_ids_and_namesakes() -> None:
    assert THREAD_ID_AMBIGUOUS in conversation.description
    assert f"at least {SHORT_THREAD_ID_MIN_CHARS} characters" in conversation.description
    assert "same_title" in conversation.description
