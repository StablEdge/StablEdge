from unittest.mock import AsyncMock, patch

import pytest

from app.primitives.function_calling import convert_to_tool_schema
from app.tools.conversation_constants import GET_PAGE_DEFAULT_LIMIT, GET_PAGE_MAX_LIMIT
from app.tools.conversation_tools import ALL_CONVERSATION_TOOLS, conversation
from app.tools.tool_errors import ToolArgumentError, describe_tool_error, is_argument_error


def _action_branches() -> dict[str, dict]:
    parameters = convert_to_tool_schema(conversation)["function"]["parameters"]
    branches = {}
    for branch in parameters["oneOf"]:
        action = branch["properties"]["action"]["const"]
        branches[action] = branch
    return branches


def test_conversation_exports_one_discriminated_tool() -> None:
    assert ALL_CONVERSATION_TOOLS == [conversation]
    assert conversation.name == "conversation"

    parameters = convert_to_tool_schema(conversation)["function"]["parameters"]
    assert parameters["discriminator"]["propertyName"] == "action"
    branches = _action_branches()
    assert set(branches) == {"search", "get", "status", "send", "reply", "create"}
    assert set(branches["status"]["properties"]) == {"action", "thread_id"}
    assert set(branches["search"]["properties"]) == {"action", "query", "limit", "before", "after"}
    assert set(branches["get"]["properties"]) == {"action", "thread_id", "segment_ids", "limit", "before", "after"}
    assert branches["get"]["properties"]["limit"]["default"] == GET_PAGE_DEFAULT_LIMIT
    assert "next_before" in branches["get"]["description"], "get 分支要说明翻页游标"
    assert "get: thread_id plus EITHER segment_ids OR limit/before/after" in conversation.description
    assert set(branches["send"]["properties"]) == {"action", "thread_id", "message", "delivery"}
    assert set(branches["reply"]["properties"]) == {"action", "message_id", "message", "delivery"}
    for action in ("send", "reply"):
        delivery = branches[action]["properties"]["delivery"]
        assert delivery["enum"] == ["queue", "steer"] and delivery["default"] == "queue"
        assert "delivery" not in branches[action].get("required", []), "不传时排队"
    assert 'delivery="steer"' in conversation.description, "插话的使用时机要写进工具描述"
    assert set(branches["create"]["properties"]) == {"action", "title", "message", "workspace", "model"}
    assert "workspace" not in branches["create"].get("required", []), "不指定时沿用当前项目"
    assert "model" not in branches["create"].get("required", []), "不指定时沿用当前模型"
    assert "`model`" in conversation.description, "用户口头指定模型时要填 model，描述里须写明"
    assert "@global" in conversation.description, "全局目标的约定值要写进工具描述"
    assert "subagent_tool" in conversation.description, "create 的描述要写清何时用它而非子代理"
    assert "from_thread_id" not in str(branches), "sender identity is never model-supplied"
    assert all(branch["additionalProperties"] is False for branch in branches.values())


@pytest.mark.asyncio
async def test_conversation_dispatches_search() -> None:
    with patch("app.tools.conversation_tools._proxy") as proxy_factory:
        proxy_factory.return_value.conversation_search = AsyncMock(
            return_value={"hits": [{"schema_version": 1, "thread_id": "thread-1"}]}
        )
        result = await conversation.ainvoke({"action": "search", "query": "architecture", "limit": 5, "before": 10})

    assert "thread-1" in result
    proxy_factory.return_value.conversation_search.assert_awaited_once_with(
        {"query": "architecture", "limit": 5, "before": 10, "after": None}
    )


@pytest.mark.asyncio
async def test_conversation_dispatches_get_and_preserves_validation() -> None:
    result = await conversation.ainvoke({"action": "get", "thread_id": ""})
    assert "required" in result


async def _get(arguments: dict, response: dict | None = None) -> tuple[str, AsyncMock]:
    with patch("app.tools.conversation_tools._proxy") as proxy_factory:
        proxy_factory.return_value.conversation_get = AsyncMock(return_value=response or {"segments": []})
        result = await conversation.ainvoke({"action": "get", **arguments})
    return result, proxy_factory.return_value.conversation_get


@pytest.mark.asyncio
async def test_get_without_segment_ids_requests_latest_page_by_default() -> None:
    page = {"segments": [{"segment_id": "u9", "index": 9}], "has_more": True, "next_before": 9}
    result, proxy = await _get({"thread_id": " thread-1 "}, page)

    proxy.assert_awaited_once_with(
        {"thread_id": "thread-1", "segment_ids": None, "limit": GET_PAGE_DEFAULT_LIMIT, "before": None, "after": None}
    )
    assert '"next_before": 9' in result


@pytest.mark.asyncio
async def test_get_forwards_cursors_and_clamps_limit() -> None:
    _, proxy = await _get({"thread_id": "t", "limit": GET_PAGE_MAX_LIMIT * 10, "before": 40})
    assert proxy.await_args.args[0]["limit"] == GET_PAGE_MAX_LIMIT
    assert proxy.await_args.args[0]["before"] == 40

    _, proxy = await _get({"thread_id": "t", "limit": 0, "after": 3})
    assert proxy.await_args.args[0]["limit"] == 1
    assert proxy.await_args.args[0]["after"] == 3


@pytest.mark.asyncio
async def test_get_with_segment_ids_keeps_legacy_request() -> None:
    _, proxy = await _get({"thread_id": "t", "segment_ids": ["a", "b"]})
    proxy.assert_awaited_once_with({"thread_id": "t", "segment_ids": ["a", "b"]})


@pytest.mark.asyncio
@pytest.mark.parametrize("paging", [{"limit": 5}, {"before": 3}, {"after": 1}])
async def test_get_rejects_segment_ids_combined_with_paging(paging: dict) -> None:
    with pytest.raises(ToolArgumentError, match="segment_ids 与 limit / before / after 不能同时传") as raised:
        await _get({"thread_id": "t", "segment_ids": ["a"], **paging})
    assert is_argument_error(raised.value)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("arguments", "expected"),
    [
        (
            {"action": "get", "thread_id": "t", "query": "x"},
            "不支持参数 get.query；get 支持：thread_id, segment_ids, limit, before, after",
        ),
        ({"action": "search", "query": "q", "thread_id": "t"}, "search 支持：query, limit, before, after"),
        ({"action": "reply", "message_id": "m", "message": "hi", "limit": 1}, "reply 支持：message_id, message"),
        ({"action": "send", "thread_id": "t", "message": "hi", "segment_ids": []}, "send 支持：thread_id, message"),
        (
            {"action": "create", "title": "t", "message": "m", "query": "x"},
            "create 支持：title, message, workspace, model",
        ),
    ],
)
async def test_unsupported_argument_lists_supported_ones(arguments: dict, expected: str) -> None:
    with pytest.raises(ToolArgumentError) as raised:
        await conversation.ainvoke(arguments)

    message = describe_tool_error(raised.value)
    assert expected in message
    assert is_argument_error(raised.value, conversation, arguments)


@pytest.mark.asyncio
async def test_get_surfaces_host_visibility_rejection() -> None:
    with patch("app.tools.conversation_tools._proxy") as proxy_factory:
        proxy_factory.return_value.conversation_get = AsyncMock(
            side_effect=RuntimeError("CONVERSATION_NOT_VISIBLE: thread is not visible")
        )
        result = await conversation.ainvoke({"action": "get", "thread_id": "hidden-thread", "limit": 5})

    assert result == "conversation_get failed: CONVERSATION_NOT_VISIBLE: thread is not visible"
