import asyncio
import json
from typing import cast

import pytest

from connector_app.generated_outbound import ChannelOperation, ChannelProvider
from connector_app.providers.base import OutboundAttachment, ProviderPayloadError
from connector_app.providers.telegram import TelegramAdapter
from connector_app.providers.webhook import WebhookAdapter
from connector_app.transport import InMemoryTransport, TransportResponse


def outbound(provider: ChannelProvider) -> dict[str, object]:
    return {
        "schema_version": 1,
        "delivery_id": "delivery-1",
        "request_id": "request-1",
        "provider": provider,
        "account_id": "account",
        "peer": {"type": "dm", "id": "42"},
        "operation": ChannelOperation.SEND,
        "message": {"text": "hello"},
        "attachment_refs": [],
        "reply_target": {},
    }


def test_webhook_normalize_and_mock_send() -> None:
    transport = InMemoryTransport([TransportResponse(200, {"message_id": "remote-1"})])
    adapter = WebhookAdapter(transport, "https://example.invalid/hook")
    event = adapter.normalize(
        {"event_id": "event-1", "peer_id": "peer", "sender_id": "sender", "text": "hello"},
        account_id="account",
    )
    assert event["provider"] == ChannelProvider.WEBHOOK
    ack = asyncio.run(adapter.send(outbound(ChannelProvider.WEBHOOK)))  # type: ignore[arg-type]
    assert ack["provider_message_id"] == "remote-1"
    assert len(transport.requests) == 1


def test_webhook_file_goes_out_as_one_multipart_post_with_the_delivery_beside_it() -> None:
    transport = InMemoryTransport([TransportResponse(200, {"message_id": "remote-2"})])
    adapter = WebhookAdapter(transport, "https://example.invalid/hook")
    request = outbound(ChannelProvider.WEBHOOK) | {
        "operation": ChannelOperation.FILE,
        "message": {"type": "image", "text": "", "name": "shot.png"},
        "attachment_refs": ["a1"],
    }
    attachment = OutboundAttachment("a1", "shot.png", "image/png", b"png-bytes")

    ack = asyncio.run(adapter.send_attachment(request, attachment))  # type: ignore[arg-type]

    assert ack["status"] == "delivered"
    assert ack["provider_message_id"] == "remote-2"
    (upload,) = transport.uploads
    assert upload["endpoint"] == "https://example.invalid/hook"
    assert upload["file_field"] == "file"
    assert upload["file_name"] == "shot.png"
    assert upload["file_bytes"] == b"png-bytes"
    fields = cast(dict[str, str], upload["fields"])
    # 对面拿到的投递与发文字时同形，只多一个文件字段。
    assert json.loads(fields["payload"])["delivery_id"] == "delivery-1"
    assert transport.requests == []


def test_webhook_file_refused_by_the_far_side_is_a_failure() -> None:
    transport = InMemoryTransport([TransportResponse(413, {})])
    adapter = WebhookAdapter(transport, "https://example.invalid/hook")
    attachment = OutboundAttachment("a1", "big.zip", "application/zip", b"zip")
    ack = asyncio.run(adapter.send_attachment(outbound(ChannelProvider.WEBHOOK), attachment))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["retryable"] is False


def test_telegram_normalize_and_mock_send() -> None:
    transport = InMemoryTransport([TransportResponse(200, {"ok": True, "result": {"message_id": 99}})])
    adapter = TelegramAdapter(transport, "https://api.telegram.invalid/bot-redacted")
    event = adapter.normalize(
        {
            "update_id": 7,
            "message": {
                "message_id": 8,
                "chat": {"id": 42, "type": "private"},
                "from": {"id": 9},
                "text": "hello",
            },
        },
        account_id="bot",
    )
    assert event["event_id"] == "telegram:7"
    ack = asyncio.run(adapter.send(outbound(ChannelProvider.TELEGRAM)))  # type: ignore[arg-type]
    assert ack["provider_message_id"] == "99"


def test_telegram_long_reply_is_split_into_sendable_chunks() -> None:
    """A reply over the provider limit must arrive in pieces, not fail wholesale."""
    transport = InMemoryTransport(
        [
            TransportResponse(200, {"ok": True, "result": {"message_id": 1}}),
            TransportResponse(200, {"ok": True, "result": {"message_id": 2}}),
        ]
    )
    adapter = TelegramAdapter(transport, "https://api.telegram.invalid/bot-redacted")
    request = outbound(ChannelProvider.TELEGRAM)
    paragraph = "x" * 3000 + "\n"
    request["message"] = {"text": paragraph * 2}

    ack = asyncio.run(adapter.send(request))  # type: ignore[arg-type]

    assert ack["status"] == "delivered"
    # First chunk's id is what the human sees as "the reply".
    assert ack["provider_message_id"] == "1"
    assert len(transport.requests) == 2
    sent = [str(call["body"]["text"]) for call in transport.requests]  # type: ignore[index]
    assert all(len(chunk) <= 4096 for chunk in sent)
    # Seams fall on line breaks and nothing is dropped.
    assert "".join(sent) == paragraph * 2


def test_telegram_failed_chunk_fails_the_whole_delivery() -> None:
    transport = InMemoryTransport(
        [
            TransportResponse(200, {"ok": True, "result": {"message_id": 1}}),
            TransportResponse(429, {"ok": False}),
        ]
    )
    adapter = TelegramAdapter(transport, "https://api.telegram.invalid/bot-redacted")
    request = outbound(ChannelProvider.TELEGRAM)
    request["message"] = {"text": "y" * 9000}

    ack = asyncio.run(adapter.send(request))  # type: ignore[arg-type]

    # Partial delivery must not be recorded as done, and 429 stays retryable.
    assert ack["status"] == "failed"
    assert ack["retryable"] is True
    assert len(transport.requests) == 2


def telegram_update(**content: object) -> dict[str, object]:
    message = {"message_id": 8, "chat": {"id": 42, "type": "private"}, "from": {"id": 9}, **content}
    return {"update_id": 7, "message": message}


def test_telegram_photo_reaches_the_agent_with_its_caption() -> None:
    adapter = TelegramAdapter(InMemoryTransport(), "https://api.telegram.invalid/bot-redacted")
    event = adapter.normalize(telegram_update(photo=[{"file_id": "f"}], caption=" 这是什么 "), account_id="bot")
    assert event["message"] == {
        "type": "unsupported",
        "text": "这是什么\n[对方发来一条 photo 消息，当前无法读取其内容]",
    }
    sticker = adapter.normalize(telegram_update(sticker={"file_id": "s"}), account_id="bot")
    assert sticker["message"] == {"type": "unsupported", "text": "[对方发来一条 sticker 消息，当前无法读取其内容]"}


def test_telegram_service_messages_are_still_dropped() -> None:
    # Answering "someone joined the group" would run the agent on every group event.
    adapter = TelegramAdapter(InMemoryTransport(), "https://api.telegram.invalid/bot-redacted")
    with pytest.raises(ProviderPayloadError):
        adapter.normalize(telegram_update(new_chat_members=[{"id": 10}]), account_id="bot")


def test_invalid_provider_payload_is_rejected() -> None:
    adapter = WebhookAdapter(InMemoryTransport(), "https://example.invalid")
    with pytest.raises(ProviderPayloadError, match="CHANNEL_PROVIDER_PAYLOAD_INVALID"):
        adapter.normalize({"event_id": "only-one-field"}, account_id="account")
