"""DingTalk outbound attachments: legacy-token upload, then a media message over the robot API."""

import asyncio
import json

from connector_app.providers.base import OutboundAttachment
from connector_app.providers.dingtalk import DingTalkAdapter
from connector_app.transport import InMemoryTransport, TransportResponse

LEGACY_TOKEN_OK = TransportResponse(200, {"errcode": 0, "access_token": "legacy-1", "expires_in": 7200})
TOKEN_OK = TransportResponse(200, {"accessToken": "tok-1", "expireIn": 7200})
SENT = TransportResponse(200, {"processQueryKey": "pq-1"})


def uploaded(media_id: str = "@media-1") -> TransportResponse:
    return TransportResponse(200, {"errcode": 0, "media_id": media_id, "type": "image"})


def request(*, dm: bool = True) -> dict[str, object]:
    return {
        "schema_version": 1,
        "delivery_id": "delivery-1",
        "request_id": "file:dingtalk:1",
        "provider": "dingtalk",
        "account_id": "client-id",
        "peer": {"type": "dm", "id": "cid-1"} if dm else {"type": "group", "id": "cid-group"},
        "operation": "send",
        "message": {"type": "text", "text": ""},
        "attachment_refs": ["att-1"],
        "reply_target": {"staff_id": "staff-9"} if dm else {},
    }


def attachment(name: str = "shot.jpg", mime: str = "image/jpeg") -> OutboundAttachment:
    return OutboundAttachment(attachment_id="att-1", name=name, mime_type=mime, data=b"\xff\xd8bytes")


def adapter(responses: list[TransportResponse]) -> tuple[DingTalkAdapter, InMemoryTransport]:
    transport = InMemoryTransport(responses)
    return DingTalkAdapter(transport, client_id="client-id", client_secret="client-secret"), transport


def test_image_is_uploaded_with_the_legacy_token_and_sent_as_an_image_message() -> None:
    dingtalk, transport = adapter([LEGACY_TOKEN_OK, uploaded(), TOKEN_OK, SENT])
    ack = asyncio.run(dingtalk.send_attachment(request(), attachment()))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert ack["provider_message_id"] == "pq-1"
    legacy_call = transport.requests[0]
    assert legacy_call["method"] == "GET"
    assert legacy_call["endpoint"].startswith("https://oapi.dingtalk.com/gettoken?")
    (upload_call,) = transport.uploads
    assert upload_call["endpoint"] == "https://oapi.dingtalk.com/media/upload?access_token=legacy-1&type=image"
    assert upload_call["file_field"] == "media"
    assert upload_call["fields"] == {"type": "image"}
    assert upload_call["file_bytes"] == b"\xff\xd8bytes"
    send_call = transport.requests[-1]
    assert send_call["endpoint"] == "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend"
    assert send_call["body"]["userIds"] == ["staff-9"]
    assert send_call["body"]["msgKey"] == "sampleImageMsg"
    assert json.loads(send_call["body"]["msgParam"]) == {"photoURL": "@media-1"}


def test_document_goes_up_as_a_file_and_keeps_its_name_and_type() -> None:
    dingtalk, transport = adapter([LEGACY_TOKEN_OK, uploaded("@file-1"), TOKEN_OK, SENT])
    ack = asyncio.run(
        dingtalk.send_attachment(request(dm=False), attachment("报告.PDF", "application/pdf"))  # type: ignore[arg-type]
    )
    assert ack["status"] == "delivered"
    assert transport.uploads[0]["fields"] == {"type": "file"}
    send_call = transport.requests[-1]
    assert send_call["endpoint"] == "https://api.dingtalk.com/v1.0/robot/groupMessages/send"
    assert send_call["body"]["openConversationId"] == "cid-group"
    assert send_call["body"]["msgKey"] == "sampleFile"
    assert json.loads(send_call["body"]["msgParam"]) == {
        "mediaId": "@file-1",
        "fileName": "报告.PDF",
        "fileType": "pdf",
    }


def test_picture_format_the_image_upload_refuses_goes_up_as_a_file() -> None:
    dingtalk, transport = adapter([LEGACY_TOKEN_OK, uploaded(), TOKEN_OK, SENT])
    asyncio.run(dingtalk.send_attachment(request(), attachment("shot.webp", "image/webp")))  # type: ignore[arg-type]
    assert transport.uploads[0]["fields"] == {"type": "file"}
    assert transport.requests[-1]["body"]["msgKey"] == "sampleFile"


def test_legacy_token_is_reused_across_attachments() -> None:
    dingtalk, transport = adapter([LEGACY_TOKEN_OK, uploaded(), TOKEN_OK, SENT, uploaded(), SENT])
    asyncio.run(dingtalk.send_attachment(request(), attachment()))  # type: ignore[arg-type]
    asyncio.run(dingtalk.send_attachment(request(), attachment()))  # type: ignore[arg-type]
    endpoints = [str(call["endpoint"]) for call in transport.requests]
    assert sum(endpoint.startswith("https://oapi.dingtalk.com/gettoken") for endpoint in endpoints) == 1
    assert len(transport.uploads) == 2


def test_refused_upload_fails_without_sending_anything() -> None:
    refused = TransportResponse(200, {"errcode": 40004, "errmsg": "不合法的媒体文件类型"})
    dingtalk, transport = adapter([LEGACY_TOKEN_OK, refused])
    ack = asyncio.run(dingtalk.send_attachment(request(), attachment("a.exe", "")))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["retryable"] is False
    assert ack["error_code"] == "CHANNEL_PROVIDER_DINGTALK_UPLOAD_FAILED"
    assert len(transport.requests) == 1


def test_stale_legacy_token_is_dropped_and_the_delivery_retried() -> None:
    stale = TransportResponse(200, {"errcode": 40014, "errmsg": "不合法的access_token"})
    dingtalk, transport = adapter([LEGACY_TOKEN_OK, stale, LEGACY_TOKEN_OK, uploaded(), TOKEN_OK, SENT])
    first = asyncio.run(dingtalk.send_attachment(request(), attachment()))  # type: ignore[arg-type]
    assert first["error_code"] == "CHANNEL_PROVIDER_DINGTALK_AUTH"
    assert first["retryable"] is True
    second = asyncio.run(dingtalk.send_attachment(request(), attachment()))  # type: ignore[arg-type]
    assert second["status"] == "delivered"
    endpoints = [str(call["endpoint"]) for call in transport.requests]
    assert sum(endpoint.startswith("https://oapi.dingtalk.com/gettoken") for endpoint in endpoints) == 2


def test_refused_legacy_token_never_uploads() -> None:
    dingtalk, transport = adapter([TransportResponse(200, {"errcode": 40089, "errmsg": "不合法的corpid或corpsecret"})])
    ack = asyncio.run(dingtalk.send_attachment(request(), attachment()))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_DINGTALK_AUTH"
    assert transport.uploads == []


def test_dm_without_a_known_person_fails_before_uploading() -> None:
    dingtalk, transport = adapter([])
    ack = asyncio.run(
        dingtalk.send_attachment(request() | {"reply_target": {}}, attachment())  # type: ignore[arg-type]
    )
    assert ack["error_code"] == "CHANNEL_PROVIDER_SESSION_EXPIRED"
    assert ack["retryable"] is False
    assert transport.requests == [] and transport.uploads == []
