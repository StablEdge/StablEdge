"""send / reply 撞上库锁时的退避重试：重试后成功、重试用尽原样返回、其他错误不重试、create 不重试。"""

import json
from unittest.mock import AsyncMock, patch

import pytest

from app.runtime.context import current_thread_id
from app.tools.conversation_constants import PEER_LOCKED_RETRIES, PEER_STORE_FAILED
from app.tools.conversation_peer_retry import is_store_locked
from app.tools.conversation_tools import conversation

SENT = {"ok": True, "message_id": "pm_1", "chain_id": "chain_1", "to_thread_id": "thread-b", "hop": 0}


def _rejected(code: str, message: str) -> dict:
    return {"ok": False, "error": {"code": code, "message": message, "retryable": False}}


LOCKED = _rejected(PEER_STORE_FAILED, "database is locked")


@pytest.fixture(autouse=True)
def main_thread():
    token = current_thread_id.set("thread-a")
    yield
    current_thread_id.reset(token)


@pytest.fixture
def sleeps():
    with patch("app.tools.conversation_peer_retry.asyncio.sleep", new=AsyncMock()) as sleep:
        yield sleep


def test_only_locked_store_failures_count() -> None:
    assert is_store_locked(LOCKED)
    assert is_store_locked(_rejected(PEER_STORE_FAILED, "Database is LOCKED: retry"))
    assert not is_store_locked(_rejected(PEER_STORE_FAILED, "no such table: peer_message"))
    assert not is_store_locked(_rejected("PEER_RATE_LIMITED", "database is locked"))
    assert not is_store_locked(SENT)
    assert not is_store_locked(None)


@pytest.mark.asyncio
async def test_send_succeeds_after_a_locked_store(sleeps: AsyncMock) -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_send = AsyncMock(side_effect=[LOCKED, SENT])
        result = await conversation.ainvoke({"action": "send", "thread_id": "thread-b", "message": "你好"})
    assert json.loads(result)["message_id"] == "pm_1"
    assert factory.return_value.peer_send.await_count == 2
    assert sleeps.await_count == 1


@pytest.mark.asyncio
async def test_reply_gives_back_the_same_error_when_retries_run_out(sleeps: AsyncMock) -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_reply = AsyncMock(return_value=LOCKED)
        result = await conversation.ainvoke({"action": "reply", "message_id": "pm_9", "message": "答"})
    assert json.loads(result) == LOCKED
    # 需求是「锁冲突重试 3 次」：1 次原始调用 + 3 次重试。
    assert factory.return_value.peer_reply.await_count == 4
    assert sleeps.await_count == PEER_LOCKED_RETRIES
    delays = [call.args[0] for call in sleeps.await_args_list]
    assert delays == sorted(delays) and delays[-1] > delays[0]


@pytest.mark.asyncio
async def test_other_failures_are_not_retried(sleeps: AsyncMock) -> None:
    other = _rejected(PEER_STORE_FAILED, "disk I/O error")
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_send = AsyncMock(return_value=other)
        result = await conversation.ainvoke({"action": "send", "thread_id": "thread-b", "message": "x"})
    assert json.loads(result) == other
    factory.return_value.peer_send.assert_awaited_once()
    sleeps.assert_not_awaited()


@pytest.mark.asyncio
async def test_create_is_never_retried(sleeps: AsyncMock) -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=LOCKED)
        result = await conversation.ainvoke({"action": "create", "title": "整理", "message": "任务"})
    assert json.loads(result)["error"]["code"] == PEER_STORE_FAILED
    factory.return_value.peer_create.assert_awaited_once()
    sleeps.assert_not_awaited()
