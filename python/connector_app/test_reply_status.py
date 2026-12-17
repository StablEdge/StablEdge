"""Streamed-reply edits and "working on it" signals (Lark reactions, Telegram typing)."""

import asyncio
import json
from typing import cast

from connector_app import operations
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers.lark import LarkAdapter
from connector_app.providers.telegram import TelegramAdapter
from connector_app.providers.webhook import WebhookAdapter
from connector_app.transport import InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"code": 0, "tenant_access_token": "t-token", "expire": 7200})
LARK_OK = TransportResponse(200, {"code": 0, "data": {}})


def request(
    operation: str, message: dict[str, object], reply_target: dict[str, object] | None = None
) -> ChannelOutboundRequest:
    return cast(
        ChannelOutboundRequest,
        {
            "schema_version": 1,
            "delivery_id": "delivery-1",
            "request_id": "stream:lark:om-1:1",
            "provider": "lark",
            "account_id": "cli_app",
            "peer": {"type": "dm", "id": "oc-1"},
            "operation": operation,
            "message": message,
            "attachment_refs": [],
            "reply_target": reply_target or {},
        },
    )


def lark(responses: list[TransportResponse]) -> tuple[LarkAdapter, InMemoryTransport]:
    transport = InMemoryTransport(responses)
    return LarkAdapter(transport, "cli_app", "app-secret"), transport


def calls(transport: InMemoryTransport) -> list[tuple[object, object]]:
    return [
        (item["method"], item["endpoint"])
        for item in transport.requests
        if "tenant_access_token" not in str(item["endpoint"])
    ]


def test_edit_rewrites_the_earlier_reply_as_rich_text() -> None:
    adapter, transport = lark([TOKEN_OK, TransportResponse(200, {"code": 0, "data": {"message_id": "om-9"}})])
    ack = asyncio.run(
        operations.edit(adapter, request("edit", {"type": "text", "text": "**更长**", "target_message_id": "om-9"}))
    )
    assert ack["status"] == "delivered"
    assert calls(transport) == [("PUT", "https://open.feishu.cn/open-apis/im/v1/messages/om-9")]
    body = cast(dict[str, object], transport.requests[-1]["body"])
    # 必须与首发同为 post：改成 text 会让 Markdown 在第二次刷新时变回源码。
    assert body["msg_type"] == "post"
    assert "**更长**" in json.loads(cast(str, body["content"]))["zh_cn"]["content"][0][0]["text"]


def test_an_edit_without_a_target_fails_without_calling_feishu() -> None:
    adapter, transport = lark([])
    ack = asyncio.run(operations.edit(adapter, request("edit", {"type": "text", "text": "x"})))
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_EDIT_TARGET_MISSING"
    assert transport.requests == []


def test_the_edit_limit_comes_back_as_a_provider_code() -> None:
    adapter, _ = lark([TOKEN_OK, TransportResponse(400, {"code": 230072, "msg": "edit limit"})])
    ack = asyncio.run(operations.edit(adapter, request("edit", {"text": "x", "target_message_id": "om-9"})))
    # 宿主靠这个码判断"该另发一条"，吞掉它就会停在半截回复上。
    assert ack["error_code"] == "CHANNEL_PROVIDER_LARK_ERROR_230072"


def test_providers_without_edit_fail_the_delivery_instead_of_crashing() -> None:
    adapter = WebhookAdapter(InMemoryTransport(), "https://example.invalid/hook")
    ack = asyncio.run(operations.edit(adapter, request("edit", {"text": "x", "target_message_id": "m"})))
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_EDIT_UNSUPPORTED"


def typing(active: bool, *, failed: bool = False) -> ChannelOutboundRequest:
    return request("typing", {"active": active, "failed": failed}, {"message_id": "om-1"})


def test_a_successful_turn_adds_then_removes_the_working_reaction() -> None:
    reaction = TransportResponse(200, {"code": 0, "data": {"reaction_id": "r-1"}})
    adapter, transport = lark([TOKEN_OK, reaction, LARK_OK])
    asyncio.run(operations.signal_typing(adapter, typing(True)))
    asyncio.run(operations.signal_typing(adapter, typing(False)))
    reactions = "https://open.feishu.cn/open-apis/im/v1/messages/om-1/reactions"
    # 成功不补任何表情：回复本身就是成功信号，每条挂个"完成"只会刷屏。
    assert calls(transport) == [("POST", reactions), ("DELETE", f"{reactions}/r-1")]
    assert cast(dict[str, object], transport.requests[1]["body"]) == {"reaction_type": {"emoji_type": "Typing"}}


def test_a_failed_turn_swaps_the_working_reaction_for_a_cross() -> None:
    reaction = TransportResponse(200, {"code": 0, "data": {"reaction_id": "r-1"}})
    adapter, transport = lark([TOKEN_OK, reaction, LARK_OK, LARK_OK])
    asyncio.run(operations.signal_typing(adapter, typing(True)))
    asyncio.run(operations.signal_typing(adapter, typing(False, failed=True)))
    assert [method for method, _ in calls(transport)] == ["POST", "DELETE", "POST"]
    assert cast(dict[str, object], transport.requests[-1]["body"]) == {"reaction_type": {"emoji_type": "CrossMark"}}


def test_a_rejected_reaction_is_swallowed_and_never_removed() -> None:
    adapter, transport = lark([TOKEN_OK, TransportResponse(400, {"code": 231002, "msg": "no permission"})])
    ack = asyncio.run(operations.signal_typing(adapter, typing(True)))
    asyncio.run(operations.signal_typing(adapter, typing(False)))
    # 挂不上就没有 reaction_id，收尾也就无可删除；输入态照样回 delivered，不进失败账。
    assert ack["status"] == "delivered"
    assert [method for method, _ in calls(transport)] == ["POST"]


def test_without_the_inbound_message_id_there_is_nothing_to_mark() -> None:
    adapter, transport = lark([])
    asyncio.run(operations.signal_typing(adapter, request("typing", {"active": True})))
    assert transport.requests == []


def test_telegram_keeps_renewing_typing_until_told_to_stop() -> None:
    transport = InMemoryTransport([TransportResponse(200, {"ok": True})] * 4)
    adapter = TelegramAdapter(transport, "https://api.telegram.org/botTOKEN")

    async def scenario() -> None:
        await adapter.set_typing("42", active=True)
        await asyncio.sleep(0)
        await adapter.set_typing("42", active=False)
        await asyncio.sleep(0)

    asyncio.run(scenario())
    assert [item["endpoint"] for item in transport.requests] == ["https://api.telegram.org/botTOKEN/sendChatAction"]
    assert transport.requests[0]["body"] == {"chat_id": "42", "action": "typing"}
