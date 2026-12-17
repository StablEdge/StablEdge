"""DingTalk Stream adapter: frame decoding, ACKs, normalisation and reply addressing."""

import asyncio
import json

import pytest

from connector_app import inbound
from connector_app.generated_inbound import ChannelProvider
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.dingtalk import (
    BOT_MESSAGE_TOPIC,
    PING_TOPIC,
    DingTalkAdapter,
    decode_stream_frame,
    stream_ack,
)
from connector_app.transport import BinaryResponse, InMemoryTransport, TransportResponse

WEBHOOK = "https://oapi.dingtalk.invalid/robot/sendBySession?session=abc"


def callback(msg_id: str = "msg-1", *, conversation: str = "cid-1", webhook: str | None = WEBHOOK) -> dict[str, object]:
    payload: dict[str, object] = {
        "msgId": msg_id,
        "conversationId": conversation,
        "conversationType": "1",
        "senderStaffId": "staff-9",
        "text": {"content": " hello "},
    }
    if webhook is not None:
        payload["sessionWebhook"] = webhook
        payload["sessionWebhookExpiredTime"] = 9_999_999_999_999
    return payload


def outbound(peer: str = "cid-1") -> dict[str, object]:
    return {
        "schema_version": 1,
        "delivery_id": "delivery-1",
        "request_id": "reply:dingtalk:msg-1",
        "provider": "dingtalk",
        "account_id": "client-id",
        "peer": {"type": "dm", "id": peer},
        "operation": "send",
        "message": {"type": "text", "text": "hi"},
        "attachment_refs": [],
        "reply_target": {},
    }


def adapter(responses: list[TransportResponse] | None = None) -> tuple[DingTalkAdapter, InMemoryTransport]:
    transport = InMemoryTransport(responses)
    return DingTalkAdapter(transport, client_id="client-id", client_secret="client-secret"), transport


def test_open_connection_exchanges_the_credential_for_an_endpoint_and_ticket() -> None:
    dingtalk, transport = adapter([TransportResponse(200, {"endpoint": "wss://stream.invalid/x", "ticket": "t-1"})])
    endpoint, ticket = asyncio.run(dingtalk.open_connection())
    assert (endpoint, ticket) == ("wss://stream.invalid/x", "t-1")
    # Stream mode dials out; nothing may require a public callback URL.
    assert str(transport.requests[0]["endpoint"]).startswith("https://api.dingtalk.com/v1.0/gateway/connections/open")
    body = transport.requests[0]["body"]
    assert isinstance(body, dict)
    assert "localIp" in body
    assert body["subscriptions"] == [
        {"type": "EVENT", "topic": "*"},
        {"type": "CALLBACK", "topic": BOT_MESSAGE_TOPIC},
    ]


def test_open_connection_reports_a_refused_credential() -> None:
    dingtalk, _ = adapter([TransportResponse(401, {"code": "Forbidden"})])
    with pytest.raises(ProviderPayloadError):
        asyncio.run(dingtalk.open_connection())


def test_normalize_maps_a_bot_callback_onto_the_wire_event() -> None:
    dingtalk, _ = adapter()
    event = dingtalk.normalize(callback(), account_id="client-id")
    assert event["provider"] == ChannelProvider.DINGTALK
    assert event["event_id"] == "dingtalk:msg-1"
    assert event["peer"] == {"type": "dm", "id": "cid-1"}
    assert event["sender"]["id"] == "staff-9"
    assert event["message"] == {"type": "text", "text": "hello"}


def test_normalize_carries_the_sender_nick_when_present() -> None:
    dingtalk, _ = adapter()
    assert "name" not in dingtalk.normalize(callback(), account_id="client-id")["sender"]
    named = dingtalk.normalize({**callback(), "senderNick": " 张三 "}, account_id="client-id")
    assert named["sender"] == {"id": "staff-9", "name": "张三"}


def test_group_conversations_are_labelled_as_groups() -> None:
    dingtalk, _ = adapter()
    payload = callback() | {"conversationType": "2"}
    assert dingtalk.normalize(payload, account_id="client-id")["peer"]["type"] == "group"


def test_callbacks_without_any_message_type_are_dropped() -> None:
    dingtalk, _ = adapter()
    with pytest.raises(ProviderPayloadError):
        dingtalk.normalize({"msgId": "m", "conversationId": "c", "senderStaffId": "s"}, account_id="client-id")


def non_text(msgtype: str, content: dict[str, object]) -> dict[str, object]:
    payload = callback()
    del payload["text"]
    payload["msgtype"] = msgtype
    payload["content"] = content
    return payload


def test_picture_arrives_as_an_attachment_and_can_still_be_answered() -> None:
    dingtalk, transport = adapter([TransportResponse(200, {"errcode": 0})])
    event = dingtalk.normalize(non_text("picture", {"downloadCode": "dc-1"}), account_id="client-id")
    message = event["message"]
    assert message["type"] == "image"
    assert message["attachments"] == [
        {"attachment_id": "dingtalk-image-msg-1-0", "name": "image.jpg", "mime_type": "image/jpeg"}
    ]
    (ref,) = dingtalk.pending_attachments(event)
    assert ref.handle == {"kind": "image", "download_code": "dc-1", "robot_code": "client-id"}
    # The reply address comes with every callback, not only text ones.
    ack = asyncio.run(dingtalk.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert transport.requests[0]["endpoint"] == WEBHOOK


def test_file_keeps_its_name_and_video_counts_as_a_file() -> None:
    dingtalk, _ = adapter()
    document = dingtalk.normalize(
        non_text("file", {"downloadCode": "dc", "fileName": "报价.pdf"}), account_id="client-id"
    )
    assert document["message"]["type"] == "file"
    assert document["message"]["attachments"][0]["name"] == "报价.pdf"
    video = dingtalk.normalize(non_text("video", {"downloadCode": "dc", "duration": 4}), account_id="client-id")
    assert video["message"]["type"] == "file"
    assert video["message"]["attachments"][0]["name"] == "video.mp4"


def test_attachment_is_fetched_through_a_short_lived_download_url() -> None:
    png = b"\x89PNG\r\n\x1a\n" + b"rest"
    transport = InMemoryTransport(
        [TOKEN_OK, TransportResponse(200, {"downloadUrl": "https://down.dingtalk.invalid/x.file"})],
        downloads=[BinaryResponse(200, png)],
    )
    dingtalk = DingTalkAdapter(transport, client_id="client-id", client_secret="client-secret")
    event = dingtalk.normalize(non_text("picture", {"downloadCode": "dc-1"}) | {"robotCode": "robot-7"}, account_id="c")
    (ref,) = dingtalk.pending_attachments(event)
    data = asyncio.run(dingtalk.fetch_attachment(ref))
    assert data == png
    resolve = transport.requests[1]
    assert resolve["endpoint"] == "https://api.dingtalk.com/v1.0/robot/messageFiles/download"
    assert resolve["body"] == {"downloadCode": "dc-1", "robotCode": "robot-7"}
    # The pre-signed URL needs no token; sending one would hand it to the CDN.
    assert transport.downloads == [{"endpoint": "https://down.dingtalk.invalid/x.file", "headers": {}}]
    # DingTalk names every download `.file`; the image is named by its bytes instead.
    assert dingtalk.describe_attachment(ref, data) == ("image.png", "image/png")


def test_unresolvable_download_code_raises_so_the_attachment_is_dropped() -> None:
    dingtalk, _ = adapter([TOKEN_OK, TransportResponse(400, {"code": "invalidDownloadCode"})])
    event = dingtalk.normalize(non_text("picture", {"downloadCode": "dc-1"}), account_id="client-id")
    (ref,) = dingtalk.pending_attachments(event)
    with pytest.raises(ProviderPayloadError):
        asyncio.run(dingtalk.fetch_attachment(ref))


def test_voice_uses_the_dingtalk_transcript_as_text() -> None:
    dingtalk, _ = adapter()
    event = dingtalk.normalize(non_text("audio", {"recognition": " 明天开会 ", "duration": 3}), account_id="client-id")
    assert event["message"] == {"type": "text", "text": "明天开会"}
    silent = dingtalk.normalize(non_text("audio", {"duration": 3}), account_id="client-id")
    assert silent["message"]["type"] == "unsupported"


def test_rich_text_keeps_its_words_next_to_its_pictures() -> None:
    dingtalk, _ = adapter()
    words_only = non_text("richText", {"richText": [{"text": "看下"}, {"text": "这个"}]})
    assert dingtalk.normalize(words_only, account_id="client-id")["message"] == {"type": "text", "text": "看下这个"}
    with_picture = non_text("richText", {"richText": [{"text": "看下这个"}, {"downloadCode": "dc", "type": "picture"}]})
    message = dingtalk.normalize(with_picture, account_id="client-id")["message"]
    assert message["type"] == "image"
    assert message["text"] == "看下这个"
    assert [item["attachment_id"] for item in message["attachments"]] == ["dingtalk-image-msg-1-1"]


def test_unknown_message_types_still_reach_the_agent_as_a_note() -> None:
    dingtalk, _ = adapter()
    event = dingtalk.normalize(non_text("interactiveCard", {}), account_id="client-id")
    assert event["message"] == {
        "type": "unsupported",
        "text": "[对方发来一条 interactiveCard 消息，当前无法读取其内容]",
    }


def test_reply_goes_to_the_session_webhook_learned_from_the_inbound() -> None:
    dingtalk, transport = adapter([TransportResponse(200, {"errcode": 0})])
    dingtalk.normalize(callback(), account_id="client-id")
    ack = asyncio.run(dingtalk.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert transport.requests[0]["endpoint"] == WEBHOOK
    assert transport.requests[0]["body"] == {"msgtype": "markdown", "markdown": {"title": "hi", "text": "hi"}}


def test_reply_without_a_known_session_fails_without_retry() -> None:
    dingtalk, transport = adapter()
    # A 1:1 chat with no inbound has no person to address, and retrying cannot invent one
    # - so the Host must not keep re-queuing it.
    ack = asyncio.run(dingtalk.send(outbound(peer="unknown")))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_PROVIDER_SESSION_EXPIRED"
    assert ack["retryable"] is False
    assert transport.requests == []


def test_expired_session_webhook_is_forgotten_rather_than_used() -> None:
    dingtalk, transport = adapter()
    payload = callback() | {"sessionWebhookExpiredTime": 1}
    dingtalk.normalize(payload, account_id="client-id")
    ack = asyncio.run(dingtalk.send(outbound()))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_SESSION_EXPIRED"
    assert transport.requests == []


TOKEN_OK = TransportResponse(200, {"accessToken": "tok-1", "expireIn": 7200})


def test_inbound_remembers_who_to_address_once_the_webhook_is_gone() -> None:
    dingtalk, _ = adapter()
    event = dingtalk.normalize(callback() | {"robotCode": "robot-7"}, account_id="client-id")
    assert event["reply_target"] == {"message_id": "msg-1", "staff_id": "staff-9", "robot_code": "robot-7"}


def test_expired_dm_falls_back_to_the_robot_api() -> None:
    dingtalk, transport = adapter([TOKEN_OK, TransportResponse(200, {"processQueryKey": "pq-1"})])
    event = dingtalk.normalize(callback() | {"sessionWebhookExpiredTime": 1}, account_id="client-id")
    request = outbound() | {"reply_target": event["reply_target"]}
    ack = asyncio.run(dingtalk.send(request))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert ack["provider_message_id"] == "pq-1"
    token_call, send_call = transport.requests
    assert token_call["endpoint"] == "https://api.dingtalk.com/v1.0/oauth2/accessToken"
    assert send_call["endpoint"] == "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend"
    assert send_call["headers"]["x-acs-dingtalk-access-token"] == "tok-1"
    body = send_call["body"]
    assert body["userIds"] == ["staff-9"]
    # No robotCode on the callback: an internal app's robot code is its client id.
    assert body["robotCode"] == "client-id"
    assert body["msgKey"] == "sampleMarkdown"
    assert json.loads(body["msgParam"]) == {"title": "hi", "text": "hi"}


def test_group_is_reachable_by_conversation_id_even_after_a_restart() -> None:
    # A task result for a group, with no inbound since the connector started.
    dingtalk, transport = adapter([TOKEN_OK, TransportResponse(200, {"processQueryKey": "pq-2"})])
    request = outbound(peer="cid-group") | {"peer": {"id": "cid-group"}}
    ack = asyncio.run(dingtalk.send(request))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    send_call = transport.requests[1]
    assert send_call["endpoint"] == "https://api.dingtalk.com/v1.0/robot/groupMessages/send"
    assert send_call["body"]["openConversationId"] == "cid-group"


def test_access_token_is_reused_until_it_nears_expiry() -> None:
    sent = TransportResponse(200, {"processQueryKey": "pq"})
    dingtalk, transport = adapter([TOKEN_OK, sent, sent])
    request = outbound(peer="cid-group") | {"peer": {"type": "group", "id": "cid-group"}}
    asyncio.run(dingtalk.send(request))  # type: ignore[arg-type]
    asyncio.run(dingtalk.send(request))  # type: ignore[arg-type]
    endpoints = [call["endpoint"] for call in transport.requests]
    assert endpoints.count("https://api.dingtalk.com/v1.0/oauth2/accessToken") == 1


def test_rate_limited_person_is_retried_later_not_dropped() -> None:
    # batchSend answers 200 and names the refused person in a list instead.
    dingtalk, _ = adapter([TOKEN_OK, TransportResponse(200, {"flowControlledStaffIdList": ["staff-9"]})])
    request = outbound() | {"reply_target": {"staff_id": "staff-9"}}
    ack = asyncio.run(dingtalk.send(request))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["retryable"] is True


def test_refused_token_fails_the_send_without_calling_the_send_api() -> None:
    dingtalk, transport = adapter([TransportResponse(400, {"code": "invalidClientSecret"})])
    request = outbound() | {"reply_target": {"staff_id": "staff-9"}}
    ack = asyncio.run(dingtalk.send(request))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_DINGTALK_AUTH"
    assert len(transport.requests) == 1


def test_long_reply_is_split_into_sendable_chunks() -> None:
    dingtalk, transport = adapter([TransportResponse(200, {"errcode": 0}), TransportResponse(200, {"errcode": 0})])
    dingtalk.normalize(callback(), account_id="client-id")
    request = outbound() | {"message": {"type": "text", "text": "x" * 5000}}
    ack = asyncio.run(dingtalk.send(request))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    # A single oversized message would be rejected outright and the human would see nothing.
    assert len(transport.requests) == 2


def test_provider_error_body_is_reported_as_failure() -> None:
    dingtalk, _ = adapter([TransportResponse(200, {"errcode": 300001, "errmsg": "token invalid"})])
    dingtalk.normalize(callback(), account_id="client-id")
    ack = asyncio.run(dingtalk.send(outbound()))  # type: ignore[arg-type]
    # DingTalk answers 200 with an error body; treating HTTP status alone as success would
    # record an undelivered reply as delivered.
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_PROVIDER_DINGTALK_ERROR"


def test_stream_frames_decode_topic_message_id_and_json_data() -> None:
    raw = json.dumps(
        {
            "specVersion": "1.0",
            "type": "CALLBACK",
            "headers": {"topic": BOT_MESSAGE_TOPIC, "messageId": "frame-1"},
            "data": json.dumps(callback()),
        }
    )
    decoded = decode_stream_frame(raw)
    assert decoded is not None
    topic, message_id, data = decoded
    assert (topic, message_id) == (BOT_MESSAGE_TOPIC, "frame-1")
    assert data["msgId"] == "msg-1"


def test_unparseable_frames_are_skipped_rather_than_fatal() -> None:
    # The socket carries callbacks, system events and keepalives; one bad frame must not
    # take the connection down.
    assert decode_stream_frame("not-json") is None
    assert decode_stream_frame(json.dumps({"headers": {}})) is None
    assert decode_stream_frame(json.dumps(["nope"])) is None


def test_stream_ack_echoes_the_message_id() -> None:
    ack = json.loads(stream_ack("frame-1", {"challenge": "verify-me"}))
    assert ack["code"] == 200
    assert ack["headers"]["messageId"] == "frame-1"
    assert json.loads(ack["data"]) == {"challenge": "verify-me"}


class FakeSocket:
    """Yields the given frames, then fails so the listener leaves the connection."""

    def __init__(self, frames: list[str]) -> None:
        self._frames = list(frames)
        self.sent: list[str] = []
        self.closed = False

    async def send(self, message: str) -> None:
        self.sent.append(message)

    async def recv(self) -> str:
        if self._frames:
            return self._frames.pop(0)
        raise ConnectionError("socket closed")

    async def close(self) -> None:
        self.closed = True


async def _ready(socket: FakeSocket) -> FakeSocket:
    return socket


def test_listener_acks_every_frame_and_forwards_only_bot_messages() -> None:
    dingtalk, _ = adapter([TransportResponse(200, {"endpoint": "wss://stream.invalid/x", "ticket": "t-1"})])
    socket = FakeSocket(
        [
            json.dumps({"headers": {"topic": PING_TOPIC, "messageId": "ping-1"}, "data": "{}"}),
            json.dumps(
                {
                    "headers": {"topic": BOT_MESSAGE_TOPIC, "messageId": "frame-1"},
                    "data": json.dumps(callback()),
                }
            ),
        ]
    )
    forwarded: list[dict[str, object]] = []
    degraded: list[str] = []
    stopping = asyncio.Event()

    async def sleep(_seconds: float) -> None:
        # The first backoff means the connection died with all frames consumed: stop there
        # instead of reconnecting forever inside a test.
        stopping.set()

    asyncio.run(
        inbound.stream_dingtalk(
            dingtalk,
            forward=forwarded.append,
            degrade=degraded.append,
            sleep=sleep,
            stopping=stopping,
            connect=lambda _url: _ready(socket),
        )
    )

    # Keepalives are acked exactly like callbacks: an unacknowledged frame is redelivered
    # and eventually costs us the connection.
    assert [json.loads(item)["headers"]["messageId"] for item in socket.sent] == ["ping-1", "frame-1"]
    assert [item["msgId"] for item in forwarded] == ["msg-1"]
    assert degraded == ["CHANNEL_PROVIDER_TRANSPORT_FAILED"]
    assert socket.closed


def test_listener_reports_a_refused_credential_and_backs_off() -> None:
    dingtalk, _ = adapter([TransportResponse(401, {})])
    stopping = asyncio.Event()

    async def sleep(_seconds: float) -> None:
        stopping.set()

    degraded: list[str] = []
    asyncio.run(
        inbound.stream_dingtalk(
            dingtalk,
            forward=lambda _payload: None,
            degrade=degraded.append,
            sleep=sleep,
            stopping=stopping,
        )
    )
    assert degraded == ["CHANNEL_PROVIDER_UNAVAILABLE"]
