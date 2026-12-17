"""WeCom adapter: callback normalisation, reply routing, streaming, rate limit and media (all mocked)."""

import asyncio
import json

import pytest

from connector_app.providers import wecom_media
from connector_app.providers.base import OutboundAttachment, ProviderPayloadError
from connector_app.providers.wecom import WecomAdapter
from connector_app.providers.wecom_constants import (
    MAX_UPLOAD_BYTES,
    RATE_PER_PEER,
    RATE_RESERVED_FOR_FINAL,
    UPLOAD_CHUNK_BYTES,
)
from connector_app.providers.wecom_rate import PeerRateLimiter
from connector_app.providers.wecom_session import WecomSession
from connector_app.transport import BinaryResponse, InMemoryTransport

AES_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY"  # base64("0123456789abcdef" * 2), unpadded
FAR_FUTURE_MS = 9_999_999_999_999


class EchoSocket:
    """Answers every frame with a receipt; ``errcodes`` maps a cmd to a refusal code."""

    def __init__(self, session: WecomSession, errcodes: dict[str, int] | None = None) -> None:
        self.session = session
        self.sent: list[dict[str, object]] = []
        self.errcodes = errcodes or {}

    async def send(self, message: str) -> None:
        frame = json.loads(message)
        self.sent.append(frame)
        receipt: dict[str, object] = {"headers": frame["headers"], "errcode": self.errcodes.get(frame["cmd"], 0)}
        if frame["cmd"] == "aibot_upload_media_init":
            receipt["body"] = {"upload_id": "up-1"}
        if frame["cmd"] == "aibot_upload_media_finish":
            receipt["body"] = {"media_id": "media-1"}
        asyncio.get_running_loop().call_soon(self.session.resolve, receipt)


def callback(**body: object) -> dict[str, object]:
    base: dict[str, object] = {
        "msgid": "m-1",
        "aibotid": "bot",
        "chattype": "single",
        "from": {"userid": "zhangsan"},
        "msgtype": "text",
        "text": {"content": " 你好 "},
    }
    return {"cmd": "aibot_msg_callback", "headers": {"req_id": "req-1"}, "body": base | body}


def outbound(text: str = "hi", *, reply: bool = True, peer: str = "zhangsan", **message: object) -> dict[str, object]:
    return {
        "schema_version": 1,
        "delivery_id": "d-1",
        "request_id": "reply:wecom:m-1",
        "provider": "wecom",
        "account_id": "bot",
        "peer": {"type": "dm", "id": peer},
        "operation": "send",
        "message": {"type": "text", "text": text, **message},
        "attachment_refs": [],
        "reply_target": {"req_id": "req-1", "reply_deadline_ms": FAR_FUTURE_MS} if reply else {},
    }


def make(
    errcodes: dict[str, int] | None = None,
    *,
    rate: PeerRateLimiter | None = None,
    downloads: list[BinaryResponse] | None = None,
    connected: bool = True,
) -> tuple[WecomAdapter, EchoSocket]:
    session = WecomSession(ack_timeout=1.0)
    socket = EchoSocket(session, errcodes)
    if connected:
        session.attach(socket)
    return WecomAdapter(InMemoryTransport(downloads=downloads), session, rate=rate), socket


def test_a_direct_message_is_addressed_by_the_sender() -> None:
    adapter, _ = make()
    event = adapter.normalize(callback(), account_id="bot")
    assert event["event_id"] == "wecom:m-1"
    assert event["provider"] == "wecom"
    assert event["peer"] == {"type": "dm", "id": "zhangsan"}
    assert event["sender"] == {"id": "zhangsan"}
    assert event["message"] == {"type": "text", "text": "你好"}
    assert event["reply_target"]["req_id"] == "req-1"


def test_a_group_message_is_addressed_by_the_chat_and_loses_the_mention() -> None:
    adapter, _ = make()
    event = adapter.normalize(
        callback(chattype="group", chatid="chat-9", text={"content": "@机器人 /stop"}), account_id="bot"
    )
    assert event["peer"] == {"type": "group", "id": "chat-9"}
    # A leading @ would otherwise hide the remote command from the Host's parser.
    assert event["message"]["text"] == "/stop"


def test_voice_arrives_as_its_transcript() -> None:
    adapter, _ = make()
    event = adapter.normalize(callback(msgtype="voice", voice={"content": "帮我看看"}), account_id="bot")
    assert event["message"] == {"type": "text", "text": "帮我看看"}


def test_images_and_mixed_messages_become_attachment_refs() -> None:
    adapter, _ = make()
    image = adapter.normalize(
        callback(msgtype="image", image={"url": "https://x.invalid/i", "aeskey": AES_KEY}), account_id="bot"
    )
    assert image["message"]["type"] == "image"
    assert [ref.handle["kind"] for ref in adapter.pending_attachments(image)] == ["image"]
    mixed = adapter.normalize(
        callback(
            msgtype="mixed",
            mixed={
                "msg_item": [
                    {"msgtype": "text", "text": {"content": "看图"}},
                    {"msgtype": "image", "image": {"url": "https://x.invalid/a", "aeskey": AES_KEY}},
                ]
            },
        ),
        account_id="bot",
    )
    assert mixed["message"]["text"] == "看图"
    assert len(adapter.pending_attachments(mixed)) == 1


def test_unknown_types_become_a_note_and_malformed_callbacks_are_refused() -> None:
    adapter, _ = make()
    event = adapter.normalize(callback(msgtype="location", location={}), account_id="bot")
    assert event["message"]["type"] == "unsupported"
    with pytest.raises(ProviderPayloadError):
        adapter.normalize(callback(chattype="group"), account_id="bot")  # group without chatid
    with pytest.raises(ProviderPayloadError):
        adapter.normalize({"cmd": "aibot_msg_callback", "headers": {}, "body": {}}, account_id="bot")


def test_a_reply_inside_the_window_is_a_finished_stream_on_the_callback_req_id() -> None:
    adapter, socket = make()
    ack = asyncio.run(adapter.send(outbound("~~旧~~ 新")))
    assert ack["status"] == "delivered"
    frame = socket.sent[0]
    assert frame["cmd"] == "aibot_respond_msg"
    assert frame["headers"] == {"req_id": "req-1"}
    assert frame["body"]["stream"]["finish"] is True
    assert frame["body"]["stream"]["content"] == "旧 新"
    assert ack["provider_message_id"] == frame["body"]["stream"]["id"]


def test_without_a_live_req_id_the_text_is_pushed_as_markdown() -> None:
    adapter, socket = make()
    ack = asyncio.run(adapter.send(outbound(reply=False, peer="chat-9")))
    assert ack["status"] == "delivered"
    assert socket.sent[0]["cmd"] == "aibot_send_msg"
    assert socket.sent[0]["body"] == {"chatid": "chat-9", "msgtype": "markdown", "markdown": {"content": "hi"}}


def test_a_partial_send_opens_a_stream_that_edits_refresh_and_the_final_edit_closes() -> None:
    adapter, socket = make()

    async def run() -> None:
        first = await adapter.send(outbound("开头", partial=True))
        stream_id = first["provider_message_id"]
        edit = outbound("开头和后续", partial=True, target_message_id=stream_id) | {"operation": "edit"}
        assert (await adapter.edit(edit))["status"] == "delivered"
        final = outbound("全文", target_message_id=stream_id) | {"operation": "edit"}
        assert (await adapter.edit(final))["status"] == "delivered"
        # Once finished the stream is closed; a further edit must fail so the Host sends anew.
        with pytest.raises(ProviderPayloadError):
            await adapter.edit(final)

    asyncio.run(run())
    finishes = [frame["body"]["stream"]["finish"] for frame in socket.sent]
    assert finishes == [False, False, True]
    assert len({frame["body"]["stream"]["id"] for frame in socket.sent}) == 1


def test_partial_frames_are_skipped_before_the_budget_runs_out_but_the_final_is_not() -> None:
    clock = [0.0]
    adapter, socket = make(rate=PeerRateLimiter(clock=lambda: clock[0]))

    async def run() -> None:
        first = await adapter.send(outbound("开头", partial=True))
        stream_id = first["provider_message_id"]
        for index in range(RATE_PER_PEER):
            edit = outbound(f"第 {index} 段", partial=True, target_message_id=stream_id) | {"operation": "edit"}
            assert (await adapter.edit(edit))["status"] == "delivered"
        final = outbound("全文", target_message_id=stream_id) | {"operation": "edit"}
        assert (await adapter.edit(final))["status"] == "delivered"

    asyncio.run(run())
    assert len(socket.sent) == RATE_PER_PEER - RATE_RESERVED_FOR_FINAL + 1
    assert socket.sent[-1]["body"]["stream"]["finish"] is True


def test_an_exhausted_budget_fails_retryably_and_frees_up_after_the_window() -> None:
    clock = [0.0]
    adapter, _ = make(rate=PeerRateLimiter(limit=1, clock=lambda: clock[0]))
    assert asyncio.run(adapter.send(outbound(reply=False)))["status"] == "delivered"
    limited = asyncio.run(adapter.send(outbound(reply=False)))
    assert (limited["status"], limited["retryable"], limited["error_code"]) == (
        "failed",
        True,
        "CHANNEL_PROVIDER_WECOM_RATE_LIMITED",
    )
    clock[0] = 61.0
    assert asyncio.run(adapter.send(outbound(reply=False)))["status"] == "delivered"


def test_server_side_rate_limit_and_other_refusals_are_told_apart() -> None:
    limited, _ = make({"aibot_send_msg": 45009})
    ack = asyncio.run(limited.send(outbound(reply=False)))
    assert (ack["error_code"], ack["retryable"]) == ("CHANNEL_PROVIDER_WECOM_RATE_LIMITED", True)
    refused, _ = make({"aibot_send_msg": 93006})
    ack = asyncio.run(refused.send(outbound(reply=False)))
    assert (ack["error_code"], ack["retryable"]) == ("CHANNEL_PROVIDER_WECOM_ERROR", False)


def test_a_partial_frame_without_a_reply_binding_is_refused_not_pushed() -> None:
    adapter, socket = make()
    ack = asyncio.run(adapter.send(outbound(reply=False, partial=True)))
    assert ack["error_code"] == "CHANNEL_EDIT_UNSUPPORTED"
    assert socket.sent == []


def test_a_refused_reply_binding_falls_back_to_a_push() -> None:
    adapter, socket = make({"aibot_respond_msg": 846605})
    ack = asyncio.run(adapter.send(outbound()))
    assert ack["status"] == "delivered"
    assert [frame["cmd"] for frame in socket.sent] == ["aibot_respond_msg", "aibot_send_msg"]


def test_a_send_while_disconnected_is_a_retryable_transport_failure() -> None:
    adapter, _ = make(connected=False)
    ack = asyncio.run(adapter.send(outbound()))
    assert (ack["error_code"], ack["retryable"]) == ("CHANNEL_PROVIDER_TRANSPORT_FAILED", True)


def test_media_decrypts_in_memory_round_trip() -> None:
    plain = b"\x89PNG\r\n\x1a\n" + b"x" * 100
    cipher = wecom_media.encrypt(plain, AES_KEY)
    adapter, _ = make(downloads=[BinaryResponse(200, cipher)])
    event = adapter.normalize(
        callback(msgtype="image", image={"url": "https://x.invalid/i", "aeskey": AES_KEY}), account_id="bot"
    )
    ref = adapter.pending_attachments(event)[0]
    data = asyncio.run(adapter.fetch_attachment(ref))
    assert data == plain
    assert adapter.describe_attachment(ref, data) == ("image.png", "image/png")


def test_a_wrong_key_is_refused_rather_than_returning_garbage() -> None:
    cipher = wecom_media.encrypt(b"hello", AES_KEY)
    other = "ZmVkY2JhOTg3NjU0MzIxMGZlZGNiYTk4NzY1NDMyMTA"
    with pytest.raises(ProviderPayloadError):
        wecom_media.decrypt(cipher, other)


def test_an_attachment_is_uploaded_in_chunks_then_sent_by_media_id() -> None:
    adapter, socket = make()
    data = b"a" * (UPLOAD_CHUNK_BYTES + 10)
    ack = asyncio.run(
        adapter.send_attachment(outbound(), OutboundAttachment("att-1", "report.pdf", "application/pdf", data))
    )
    assert ack["status"] == "delivered"
    cmds = [frame["cmd"] for frame in socket.sent]
    assert cmds == [
        "aibot_upload_media_init",
        "aibot_upload_media_chunk",
        "aibot_upload_media_chunk",
        "aibot_upload_media_finish",
        "aibot_respond_msg",
    ]
    assert [frame["body"]["chunk_index"] for frame in socket.sent[1:3]] == [0, 1]
    assert socket.sent[-1]["body"] == {"msgtype": "file", "file": {"media_id": "media-1"}}


def test_an_oversized_or_refused_upload_fails_with_the_upload_code() -> None:
    adapter, socket = make()
    huge = OutboundAttachment("att-1", "big.zip", "application/zip", b"\0" * (MAX_UPLOAD_BYTES + 1))
    ack = asyncio.run(adapter.send_attachment(outbound(), huge))
    assert ack["error_code"] == "CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED"
    assert socket.sent == []
    refused, _ = make({"aibot_upload_media_init": 40058})
    small = OutboundAttachment("att-2", "a.png", "image/png", b"png")
    ack = asyncio.run(refused.send_attachment(outbound(), small))
    assert ack["error_code"] == "CHANNEL_PROVIDER_WECOM_UPLOAD_FAILED"
