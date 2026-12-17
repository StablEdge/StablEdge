import json
from unittest.mock import AsyncMock, patch

import pytest

from app.runtime.context import current_thread_id
from app.tools.conversation_constants import CONVERSATION_CREATE_UNATTENDED, CREATE_WORKSPACE_GLOBAL
from app.tools.conversation_peer import (
    PEER_ARGUMENT_INVALID,
    PEER_GATEWAY_FAILED,
    PEER_SUBAGENT_FORBIDDEN,
)
from app.tools.conversation_tools import conversation

SENT = {"ok": True, "message_id": "pm_1", "chain_id": "chain_1", "to_thread_id": "thread-b", "hop": 0}
CREATED = {
    "ok": True,
    "thread_id": "thread-new",
    "title": "整理需求",
    "message_id": "pm_2",
    "chain_id": "chain_2",
    "status": "queued",
}


@pytest.fixture
def main_thread():
    token = current_thread_id.set("thread-a")
    yield
    current_thread_id.reset(token)


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_send_uses_current_thread_as_sender() -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_send = AsyncMock(return_value=SENT)
        result = await conversation.ainvoke({"action": "send", "thread_id": " thread-b ", "message": "你好"})
    assert json.loads(result)["message_id"] == "pm_1"
    factory.return_value.peer_send.assert_awaited_once_with(
        {"from_thread_id": "thread-a", "to_thread_id": "thread-b", "message": "你好", "delivery": "queue"}
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_send_and_reply_forward_steer_delivery() -> None:
    steered = {**SENT, "delivery": "steer"}
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_send = AsyncMock(return_value=steered)
        factory.return_value.peer_reply = AsyncMock(return_value=steered)
        sent = await conversation.ainvoke(
            {"action": "send", "thread_id": "thread-b", "message": "停一下", "delivery": "steer"}
        )
        await conversation.ainvoke({"action": "reply", "message_id": "pm_9", "message": "不对", "delivery": "steer"})
    assert json.loads(sent)["delivery"] == "steer"
    assert factory.return_value.peer_send.await_args.args[0]["delivery"] == "steer"
    assert factory.return_value.peer_reply.await_args.args[0]["delivery"] == "steer"


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_reply_and_business_errors_pass_through() -> None:
    rejected = {"ok": False, "error": {"code": "PEER_ALREADY_REPLIED", "message": "x", "retryable": False}}
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_reply = AsyncMock(return_value=rejected)
        result = await conversation.ainvoke({"action": "reply", "message_id": "pm_9", "message": "答"})
    assert json.loads(result)["error"]["code"] == "PEER_ALREADY_REPLIED"
    factory.return_value.peer_reply.assert_awaited_once_with(
        {"from_thread_id": "thread-a", "message_id": "pm_9", "message": "答", "delivery": "queue"}
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_subagent_cannot_send() -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_send = AsyncMock(return_value=SENT)
        result = await conversation.ainvoke(
            {"action": "send", "thread_id": "thread-b", "message": "冒充"},
            config={"metadata": {"subagent_worker_id": "w1"}},
        )
    assert json.loads(result)["error"]["code"] == PEER_SUBAGENT_FORBIDDEN
    factory.return_value.peer_send.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_missing_ids_and_gateway_failure() -> None:
    blank = await conversation.ainvoke({"action": "send", "thread_id": "  ", "message": "x"})
    assert json.loads(blank)["error"]["code"] == PEER_ARGUMENT_INVALID
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_reply = AsyncMock(side_effect=RuntimeError("down"))
        failed = await conversation.ainvoke({"action": "reply", "message_id": "pm_1", "message": "x"})
    assert json.loads(failed)["error"]["code"] == PEER_GATEWAY_FAILED


def test_legacy_pipeline_prefixes_peer_guide() -> None:
    from app.api.agent.contracts import MessageRequest
    from app.api.agent.invocation import _legacy_user_content
    from app.tools.conversation_peer import PEER_FOOT_GUIDE

    block = '<peer-message id="pm_1" from_thread="a" from_title="A" hop="0">\n嗨\n</peer-message>'
    req = MessageRequest(thread_id="b", model_key="m", content=block, system_origin="peer_message")
    assert _legacy_user_content(req, None, [], "") == f"{PEER_FOOT_GUIDE}\n{block}"


@pytest.mark.asyncio
async def test_unknown_current_thread_is_rejected() -> None:
    token = current_thread_id.set("")
    try:
        result = await conversation.ainvoke({"action": "send", "thread_id": "thread-b", "message": "x"})
    finally:
        current_thread_id.reset(token)
    assert json.loads(result)["error"]["code"] == PEER_ARGUMENT_INVALID


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_create_hands_the_task_to_a_new_conversation() -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=CREATED)
        result = await conversation.ainvoke(
            {"action": "create", "title": "  整理需求  ", "message": "把会议纪要整理成待办"}
        )
    assert json.loads(result)["thread_id"] == "thread-new"
    factory.return_value.peer_create.assert_awaited_once_with(
        {"from_thread_id": "thread-a", "title": "整理需求", "message": "把会议纪要整理成待办"}
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
@pytest.mark.parametrize("workspace", ["报表", CREATE_WORKSPACE_GLOBAL])
async def test_create_forwards_the_target_workspace(workspace: str) -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=CREATED)
        await conversation.ainvoke(
            {"action": "create", "title": "任务", "message": "做事", "workspace": f" {workspace} "}
        )
    factory.return_value.peer_create.assert_awaited_once_with(
        {"from_thread_id": "thread-a", "title": "任务", "message": "做事", "workspace": workspace}
    )


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_create_target_errors_keep_their_candidates() -> None:
    rejected = {
        "ok": False,
        "error": {
            "code": "PEER_WORKSPACE_AMBIGUOUS",
            "message": "2 projects",
            "retryable": False,
            "candidates": [{"uuid": "ws-3", "name": "同名"}, {"uuid": "ws-4", "name": "同名"}],
        },
    }
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=rejected)
        result = await conversation.ainvoke(
            {"action": "create", "title": "任务", "message": "做事", "workspace": "同名"}
        )
    error = json.loads(result)["error"]
    assert error["code"] == "PEER_WORKSPACE_AMBIGUOUS"
    assert [item["uuid"] for item in error["candidates"]] == ["ws-3", "ws-4"]


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_create_validates_title_and_passes_business_errors_through() -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=CREATED)
        blank = await conversation.ainvoke({"action": "create", "title": "   ", "message": "做事"})
    assert json.loads(blank)["error"]["code"] == PEER_ARGUMENT_INVALID
    factory.return_value.peer_create.assert_not_awaited()

    rejected = {"ok": False, "error": {"code": "PEER_TITLE_INVALID", "message": "x", "retryable": False}}
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=rejected)
        result = await conversation.ainvoke({"action": "create", "title": "任务", "message": "做事"})
    assert json.loads(result)["error"]["code"] == "PEER_TITLE_INVALID"


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_create_is_refused_without_a_user_to_confirm() -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=CREATED)
        result = await conversation.ainvoke(
            {"action": "create", "title": "任务", "message": "做事"},
            config={"metadata": {"unattended": True}},
        )
    assert json.loads(result)["error"]["code"] == CONVERSATION_CREATE_UNATTENDED
    factory.return_value.peer_create.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_create_gateway_failure_is_reported() -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(side_effect=RuntimeError("down"))
        result = await conversation.ainvoke({"action": "create", "title": "任务", "message": "做事"})
    assert json.loads(result)["error"]["code"] == PEER_GATEWAY_FAILED
