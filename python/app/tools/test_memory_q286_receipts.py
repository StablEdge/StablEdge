"""长期记忆写入回执（Q-286）：重复 / 相近 / 无变化、冲突附现状摘要、超时与新错误码。"""

from __future__ import annotations

import json
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from app.agent.services.approval_denial import denial_message
from app.agent.services.tool_permissions import ApprovalOutcome
from app.security_proxy import RustSecurityProxy
from app.tools import memory_actions
from app.tools.memory_constants import MEMORY_READ_TIMEOUT_S, MEMORY_ROUTE_APPEND, MEMORY_WRITE_TIMEOUT_S
from app.tools.memory_error_constants import (
    MEMORY_APPROVAL_INVALID,
    MEMORY_APPROVAL_TIMEOUT,
    MEMORY_CONFLICT_PREVIEW_CHARS,
    MEMORY_HOST_BUSY,
    MEMORY_HOST_TIMEOUT,
)
from app.tools.public_errors import public_tool_error


def _fields(receipt: str) -> dict:
    return json.loads(receipt.splitlines()[-1])


@pytest.mark.asyncio
async def test_append_duplicate_receipt_names_existing_entry() -> None:
    proxy = MagicMock()
    proxy.memory_append = AsyncMock(
        return_value={
            "success": True,
            "duplicate": True,
            "duplicate_of": "mem-3",
            "revision": 2,
            "entry": {"id": "mem-3"},
        }
    )
    receipt = await memory_actions.memory_append(proxy, "user", "同一句话", "t1")

    assert "mem-3" in receipt.splitlines()[0]
    assert _fields(receipt)["duplicate"] is True
    assert _fields(receipt)["duplicate_of"] == "mem-3"


@pytest.mark.asyncio
async def test_append_similar_receipt_is_saved_with_hint() -> None:
    proxy = MagicMock()
    similar = {"id": "mem-4", "revision": 1, "match": "near"}
    proxy.memory_append = AsyncMock(return_value={"success": True, "entry": {"id": "mem-9"}, "similar_to": similar})
    receipt = await memory_actions.memory_append(proxy, "project", "相近的一句话", "t1")

    assert receipt.startswith("Memory saved to project scope.")
    assert "mem-4" in receipt
    assert _fields(receipt) == {"similar_to": similar}


@pytest.mark.asyncio
async def test_update_unchanged_receipt_keeps_revision() -> None:
    proxy = MagicMock()
    proxy.memory_update = AsyncMock(return_value={"id": "mem-1", "revision": 5, "unchanged": True})
    receipt = await memory_actions.memory_update(proxy, "mem-1", "原样", "t1", 5)

    assert "5" in receipt.splitlines()[0]
    assert _fields(receipt)["unchanged"] is True


@pytest.mark.asyncio
async def test_conflict_receipt_carries_redacted_short_preview() -> None:
    proxy = MagicMock()
    proxy.memory_update = AsyncMock(side_effect=RuntimeError("MEMORY_REVISION_CONFLICT: actual revision is 4"))
    proxy.memory_get = AsyncMock(
        return_value={"id": "mem-1", "text": "token sk-abcdefghijklmnopqrstuvwx " + "长" * 400}
    )
    receipt = await memory_actions.memory_update(proxy, "mem-1", "新", "t1", 3)

    error = _fields(receipt)["error"]
    assert error["current_revision"] == 4
    assert len(error["current_preview"]) == MEMORY_CONFLICT_PREVIEW_CHARS
    assert "sk-abcdefghijklmnopqrstuvwx" not in error["current_preview"]


@pytest.mark.asyncio
async def test_conflict_preview_is_omitted_when_read_fails() -> None:
    proxy = MagicMock()
    proxy.memory_forget = AsyncMock(side_effect=RuntimeError("MEMORY_REVISION_CONFLICT: actual revision is 2"))
    proxy.memory_get = AsyncMock(side_effect=RuntimeError("down"))
    receipt = await memory_actions.memory_forget(proxy, "mem-1", "t1", 1)

    assert "current_preview" not in _fields(receipt)["error"]


@pytest.mark.asyncio
async def test_gateway_timeout_becomes_coded_error_and_writes_use_longer_timeout() -> None:
    proxy = RustSecurityProxy("http://127.0.0.1:1")
    post = AsyncMock(side_effect=httpx.ReadTimeout("slow"))
    with patch.object(proxy, "_post_json", post), pytest.raises(RuntimeError) as raised:
        await proxy.memory_append("user", "x", "t1")
    assert str(raised.value).startswith(MEMORY_HOST_TIMEOUT)
    assert post.await_args.args[0] == MEMORY_ROUTE_APPEND
    assert post.await_args.args[2] == MEMORY_WRITE_TIMEOUT_S

    read = AsyncMock(return_value={"deep": []})
    with patch.object(proxy, "_post_json", read):
        await proxy.memory_read("user", "t1")
    assert read.await_args.args[2] == MEMORY_READ_TIMEOUT_S
    assert public_tool_error("memory", raised.value).startswith(f"Error: {MEMORY_HOST_TIMEOUT}:")


@pytest.mark.parametrize(
    ("code", "retryable"),
    [(MEMORY_HOST_BUSY, "true"), (MEMORY_HOST_TIMEOUT, "true"), (MEMORY_APPROVAL_INVALID, "false")],
)
def test_new_codes_have_public_messages(code: str, retryable: str) -> None:
    text = public_tool_error("memory", RuntimeError(f'{{"error":"{code}: detail"}}'))
    assert text.startswith(f"Error: {code}:")
    assert text.endswith(f"(retryable={retryable})")
    assert "detail" not in text


def test_memory_write_timeout_denial_tells_model_not_to_retry() -> None:
    args = {"action": "append", "scope": "user", "text": "x"}
    assert MEMORY_APPROVAL_TIMEOUT in denial_message("memory", args, ApprovalOutcome.TIMEOUT)
    assert MEMORY_APPROVAL_TIMEOUT not in denial_message("memory", args, ApprovalOutcome.REJECTED)
    assert MEMORY_APPROVAL_TIMEOUT not in denial_message("memory", {"action": "read"}, ApprovalOutcome.TIMEOUT)
