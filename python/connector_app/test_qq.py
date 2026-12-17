"""QQ adapter: normalisation, token refresh, passive-reply budget, media and error classes."""

import asyncio
import time

import pytest

from connector_app.providers import qq_window
from connector_app.providers.base import OutboundAttachment, ProviderPayloadError
from connector_app.providers.qq import MAX_MEDIA_BYTES, MAX_TEXT_CHARS, QQAdapter, fit_to_budget
from connector_app.providers.qq_api import (
    TOKEN_ENDPOINT,
    TOKEN_REFRESH_MARGIN_S,
    QQApi,
    QQAuthError,
    QQToken,
)
from connector_app.transport import BinaryResponse, InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"access_token": "tok-1", "expires_in": "7200"})
SENT = TransportResponse(200, {"id": "sent-1"})


def adapter(responses: list[TransportResponse] | None = None) -> tuple[QQAdapter, InMemoryTransport]:
    transport = InMemoryTransport([TOKEN_OK, *(responses or [])])
    return QQAdapter(transport, app_id="app-1", app_secret="secret-1"), transport


def c2c(msg_id: str = "m-1", content: str = "你好", **extra: object) -> dict[str, object]:
    return {
        "t": "C2C_MESSAGE_CREATE",
        "d": {"id": msg_id, "content": content, "author": {"user_openid": "u-1"}, **extra},
    }


def outbound(peer: str, text: str = "hi", *, reply_to: str | None = "m-1", received_at: int | None = None) -> dict:
    target: dict[str, object] = {}
    if reply_to:
        target = {"message_id": reply_to, "received_at": received_at or int(time.time() * 1000)}
    return {
        "schema_version": 1,
        "delivery_id": "d-1",
        "request_id": "reply:qq:m-1",
        "provider": "qq",
        "account_id": "app-1",
        "peer": {"id": peer},
        "operation": "send",
        "message": {"type": "text", "text": text},
        "attachment_refs": [],
        "reply_target": target,
    }


def test_c2c_message_normalises_to_a_dm_with_a_prefixed_peer() -> None:
    qq, _ = adapter()
    event = qq.normalize(c2c(), account_id="app-1")
    assert event["provider"] == "qq"
    assert event["event_id"] == "qq:m-1"
    assert event["peer"] == {"type": "dm", "id": "c2c:u-1"}
    assert event["sender"] == {"id": "u-1"}
    assert event["message"] == {"type": "text", "text": "你好"}
    assert event["reply_target"]["message_id"] == "m-1"


def test_group_and_channel_mentions_map_onto_their_own_peer_kinds() -> None:
    qq, _ = adapter()
    group = qq.normalize(
        {
            "t": "GROUP_AT_MESSAGE_CREATE",
            "d": {"id": "g-1", "content": " hi", "group_openid": "G", "author": {"member_openid": "M"}},
        },
        account_id="app-1",
    )
    assert group["peer"] == {"type": "group", "id": "group:G"}
    assert group["sender"]["id"] == "M"
    channel = qq.normalize(
        {
            "t": "AT_MESSAGE_CREATE",
            "d": {"id": "c-1", "content": "<@!123> 看看", "channel_id": "C", "author": {"id": "A", "username": "老王"}},
        },
        account_id="app-1",
    )
    assert channel["peer"] == {"type": "channel", "id": "channel:C"}
    assert channel["message"]["text"] == "看看"
    assert channel["sender"] == {"id": "A", "name": "老王"}


def test_unknown_or_empty_events_are_payload_errors() -> None:
    qq, _ = adapter()
    with pytest.raises(ProviderPayloadError):
        qq.normalize({"t": "GUILD_CREATE", "d": {"id": "x"}}, account_id="app-1")
    with pytest.raises(ProviderPayloadError):
        qq.normalize(c2c(content="  "), account_id="app-1")


def test_attachments_become_refs_and_are_fetched_without_the_token() -> None:
    qq, transport = adapter()
    transport._downloads = [BinaryResponse(200, b"png")]
    event = qq.normalize(
        c2c(content="", attachments=[{"url": "//cdn.invalid/a.png", "content_type": "image/png", "filename": "a.png"}]),
        account_id="app-1",
    )
    assert event["message"]["type"] == "image"
    (ref,) = qq.pending_attachments(event)
    assert ref.handle["url"] == "https://cdn.invalid/a.png"
    assert asyncio.run(qq.fetch_attachment(ref)) == b"png"
    assert transport.downloads[0]["headers"] == {}


def test_token_is_refreshed_120s_before_expiry() -> None:
    now = [1000.0]
    transport = InMemoryTransport([TOKEN_OK, TransportResponse(200, {"access_token": "tok-2", "expires_in": "7200"})])
    token = QQToken(transport, "app-1", "secret-1", clock=lambda: now[0])
    assert asyncio.run(token.get()) == "tok-1"
    now[0] += 7200 - TOKEN_REFRESH_MARGIN_S - 1
    assert asyncio.run(token.get()) == "tok-1"
    now[0] += 2
    assert asyncio.run(token.get()) == "tok-2"
    assert transport.requests[0]["endpoint"] == TOKEN_ENDPOINT
    assert transport.requests[0]["body"] == {"appId": "app-1", "clientSecret": "secret-1"}


def test_refused_credential_is_an_auth_error_even_with_http_200() -> None:
    token = QQToken(InMemoryTransport([TransportResponse(200, {"code": 100016, "message": "invalid appid"})]), "a", "s")
    with pytest.raises(QQAuthError):
        asyncio.run(token.get())


def test_passive_reply_carries_msg_id_and_increments_msg_seq() -> None:
    qq, transport = adapter([SENT, SENT])
    asyncio.run(qq.send(outbound("c2c:u-1")))  # type: ignore[arg-type]
    asyncio.run(qq.send(outbound("c2c:u-1")))  # type: ignore[arg-type]
    sends = transport.requests[1:]
    assert str(sends[0]["endpoint"]).endswith("/v2/users/u-1/messages")
    assert sends[0]["headers"]["authorization"] == "QQBot tok-1"
    assert [(s["body"]["msg_id"], s["body"]["msg_seq"]) for s in sends] == [("m-1", 1), ("m-1", 2)]


def test_c2c_fifth_reply_is_refused_with_the_quota_code() -> None:
    qq, transport = adapter([SENT] * qq_window.C2C_QUOTA)
    for _ in range(qq_window.C2C_QUOTA):
        assert asyncio.run(qq.send(outbound("c2c:u-1")))["status"] == "delivered"  # type: ignore[arg-type]
    ack = asyncio.run(qq.send(outbound("c2c:u-1")))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_REPLY_QUOTA_EXHAUSTED"
    assert len(transport.requests) == 1 + qq_window.C2C_QUOTA


def test_group_sixth_reply_is_refused_with_the_quota_code() -> None:
    qq, _ = adapter([SENT] * qq_window.GROUP_QUOTA)
    for _ in range(qq_window.GROUP_QUOTA):
        assert asyncio.run(qq.send(outbound("group:G")))["status"] == "delivered"  # type: ignore[arg-type]
    ack = asyncio.run(qq.send(outbound("group:G")))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_REPLY_QUOTA_EXHAUSTED"


def test_reply_after_the_group_window_closes_is_refused_without_calling_qq() -> None:
    qq, transport = adapter()
    stale = int(time.time() * 1000) - qq_window.GROUP_WINDOW_S * 1000
    ack = asyncio.run(qq.send(outbound("group:G", received_at=stale)))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_REPLY_WINDOW_EXPIRED"
    assert transport.requests == []


def test_long_reply_is_merged_into_the_remaining_budget() -> None:
    chunks = ["a" * MAX_TEXT_CHARS] * 7
    fitted = fit_to_budget(chunks, 4)
    assert len(fitted) == 4
    assert fitted[-1].endswith("…")
    assert all(len(chunk) <= MAX_TEXT_CHARS for chunk in fitted)
    assert fit_to_budget(chunks, None) == chunks


def test_active_message_without_reply_target_has_no_msg_id() -> None:
    qq, transport = adapter([SENT])
    asyncio.run(qq.send(outbound("group:G", reply_to=None)))  # type: ignore[arg-type]
    assert "msg_id" not in transport.requests[1]["body"]


def test_unauthorised_send_reports_the_auth_code() -> None:
    qq, _ = adapter([TransportResponse(401, {})])
    ack = asyncio.run(qq.send(outbound("c2c:u-1")))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_QQ_AUTH"


def test_server_error_is_retryable_and_business_error_is_not() -> None:
    qq, _ = adapter([TransportResponse(502, {})])
    assert asyncio.run(qq.send(outbound("c2c:u-1")))["retryable"] is True  # type: ignore[arg-type]
    qq, _ = adapter([TransportResponse(200, {"code": 40034, "message": "x"})])
    ack = asyncio.run(qq.send(outbound("c2c:u-1")))  # type: ignore[arg-type]
    assert (ack["error_code"], ack["retryable"]) == ("CHANNEL_PROVIDER_QQ_ERROR", False)


def test_image_is_uploaded_then_sent_as_media() -> None:
    qq, transport = adapter([TransportResponse(200, {"file_info": "FI"}), SENT])
    file = OutboundAttachment("att-1", "a.png", "image/png", b"\x89PNG")
    ack = asyncio.run(qq.send_attachment(outbound("group:G"), file))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    upload, send = transport.requests[1], transport.requests[2]
    assert str(upload["endpoint"]).endswith("/v2/groups/G/files")
    assert upload["body"]["file_type"] == 1
    assert send["body"]["msg_type"] == 7 and send["body"]["media"] == {"file_info": "FI"}


def test_oversized_media_and_non_image_in_channels_are_refused_up_front() -> None:
    qq, transport = adapter()
    big = OutboundAttachment("att-1", "a.zip", "application/zip", b"0" * (MAX_MEDIA_BYTES + 1))
    too_large = asyncio.run(qq.send_attachment(outbound("c2c:u-1"), big))  # type: ignore[arg-type]
    assert too_large["error_code"] == "CHANNEL_PROVIDER_QQ_MEDIA_TOO_LARGE"
    doc = OutboundAttachment("att-2", "a.pdf", "application/pdf", b"%PDF")
    ack = asyncio.run(qq.send_attachment(outbound("channel:C"), doc))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_ATTACHMENT_UNSUPPORTED"
    assert transport.requests == []


def test_failed_upload_is_reported_as_an_upload_failure() -> None:
    qq, _ = adapter([TransportResponse(200, {"code": 850027})])
    file = OutboundAttachment("att-1", "a.txt", "text/plain", b"x")
    ack = asyncio.run(qq.send_attachment(outbound("c2c:u-1"), file))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_QQ_UPLOAD_FAILED"


def test_malformed_peer_ids_fail_without_a_network_call() -> None:
    qq, transport = adapter()
    ack = asyncio.run(qq.send(outbound("u-1")))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_PAYLOAD_INVALID"
    assert transport.requests == []


def test_api_is_reusable_with_an_injected_token() -> None:
    transport = InMemoryTransport([TOKEN_OK, TransportResponse(200, {"url": "wss://gw.invalid"})])
    api = QQApi(transport, QQToken(transport, "a", "s"))
    assert asyncio.run(api.gateway_url()) == "wss://gw.invalid"
