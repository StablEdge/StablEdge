"""弹卡前查重与合卡键（Q-286）：完全相同不弹卡、相近照弹带提示、宿主连不上时的退路。"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.tools.memory_card_precheck import (
    CARD_FIELD_CONTEXT_UNAVAILABLE,
    RAW_CONTENT_KEY_PREFIX,
    memory_card_precheck,
)
from app.tools.memory_constants import MEMORY_GROUP_CARD_FIELD
from app.tools.memory_error_constants import MEMORY_MATCH_EXACT, MEMORY_RESULT_FIELD_SIMILAR_TO


def _proxy(result: dict | None = None, error: Exception | None = None) -> MagicMock:
    proxy = MagicMock()
    proxy.memory_duplicate = AsyncMock(return_value=result or {}, side_effect=error)
    return proxy


@pytest.mark.asyncio
async def test_exact_duplicate_skips_the_card_with_success_receipt() -> None:
    found = {"id": "mem-7", "revision": 3, "match": MEMORY_MATCH_EXACT}
    proxy = _proxy({"norm_hash": "h", "workspace_uuid": "ws", "duplicate": found})

    extra, receipt = await memory_card_precheck(
        proxy, {"action": "append", "scope": "project", "kind": "deep", "text": "回复用简体中文"}, "thread-1"
    )

    assert extra == {}
    assert "mem-7" in receipt
    fields = json.loads(receipt.splitlines()[-1])
    assert fields == {"duplicate": True, "duplicate_of": "mem-7", "revision": 3, "match": MEMORY_MATCH_EXACT}
    proxy.memory_duplicate.assert_awaited_once_with(
        "project", "thread-1", "回复用简体中文", kind="deep", title=None
    )


@pytest.mark.asyncio
async def test_near_duplicate_still_shows_card_with_similar_to() -> None:
    near = {"id": "mem-8", "revision": 1, "match": "near", "similarity": 0.93}
    proxy = _proxy({"norm_hash": "h1", "workspace_uuid": "ws-1", "duplicate": near})

    extra, receipt = await memory_card_precheck(proxy, {"action": "append", "scope": "project", "note": "x"}, "t")

    assert receipt == ""
    assert extra[MEMORY_RESULT_FIELD_SIMILAR_TO] == near
    assert extra[MEMORY_GROUP_CARD_FIELD] == {
        "action": "append",
        "scope": "project",
        "workspace_uuid": "ws-1",
        "kind": "experience",
        "content_key": "h1",
    }


@pytest.mark.asyncio
async def test_host_unreachable_user_scope_falls_back_to_raw_hash() -> None:
    proxy = _proxy(error=RuntimeError("down"))
    first, _ = await memory_card_precheck(proxy, {"action": "append", "scope": "user", "text": " a "}, "t1")
    second, _ = await memory_card_precheck(proxy, {"action": "append", "scope": "user", "text": "a"}, "t2")

    assert first[CARD_FIELD_CONTEXT_UNAVAILABLE] is True
    key = first[MEMORY_GROUP_CARD_FIELD]["content_key"]
    assert key.startswith(RAW_CONTENT_KEY_PREFIX)
    assert key == second[MEMORY_GROUP_CARD_FIELD]["content_key"]


@pytest.mark.asyncio
async def test_host_unreachable_project_scope_is_not_grouped() -> None:
    proxy = _proxy(error=RuntimeError("down"))
    extra, receipt = await memory_card_precheck(proxy, {"action": "append", "scope": "project", "text": "a"}, "t")

    assert receipt == ""
    assert extra == {CARD_FIELD_CONTEXT_UNAVAILABLE: True}


@pytest.mark.asyncio
async def test_update_groups_only_identical_parameters_without_host_call() -> None:
    proxy = _proxy()
    base = {"action": "update", "memory_id": "mem-1", "expected_revision": 2, "text": "新内容", "tags": ["b", "a"]}
    same, _ = await memory_card_precheck(proxy, {**base, "tags": ["a", "b"]}, "t1")
    other, _ = await memory_card_precheck(proxy, {**base, "expected_revision": 3}, "t2")
    original, _ = await memory_card_precheck(proxy, base, "t3")

    key = original[MEMORY_GROUP_CARD_FIELD]["content_key"]
    assert same[MEMORY_GROUP_CARD_FIELD]["content_key"] == key
    assert other[MEMORY_GROUP_CARD_FIELD]["content_key"] != key
    proxy.memory_duplicate.assert_not_awaited()


@pytest.mark.asyncio
async def test_read_actions_have_no_precheck() -> None:
    proxy = _proxy()
    assert await memory_card_precheck(proxy, {"action": "search", "query": "x"}, "t") == ({}, "")
    proxy.memory_duplicate.assert_not_awaited()
