"""Lark adapter: event normalisation, tenant token caching and reply sending."""

import asyncio
import json
import logging
from typing import cast

import pytest

from connector_app.generated_inbound import ChannelProvider
from connector_app.providers.base import OutboundAttachment, ProviderPayloadError
from connector_app.providers.lark import LarkAdapter, _drop_heartbeat_records, _event_payload
from connector_app.providers.lark_ws import _drop_payload_records
from connector_app.transport import BinaryResponse, InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"code": 0, "tenant_access_token": "t-token", "expire": 7200})


def event(message_id: str = "om-1", *, chat_type: str = "p2p", text: str = " hello ") -> dict[str, object]:
    return {
        "event": {
            "sender": {"sender_id": {"open_id": "ou-9"}},
            "message": {
                "message_id": message_id,
                "chat_id": "oc-1",
                "chat_type": chat_type,
                "message_type": "text",
                "content": json.dumps({"text": text}),
            },
        }
    }


def outbound() -> dict[str, object]:
    return {
        "schema_version": 1,
        "delivery_id": "delivery-1",
        "request_id": "reply:lark:om-1",
        "provider": "lark",
        "account_id": "cli_app",
        "peer": {"type": "dm", "id": "oc-1"},
        "operation": "send",
        "message": {"type": "text", "text": "hi"},
        "attachment_refs": [],
        "reply_target": {},
    }


def adapter(responses: list[TransportResponse] | None = None) -> tuple[LarkAdapter, InMemoryTransport]:
    transport = InMemoryTransport(responses)
    return LarkAdapter(transport, "cli_app", "app-secret"), transport


def token_requests(transport: InMemoryTransport) -> int:
    return sum(1 for item in transport.requests if "tenant_access_token" in str(item["endpoint"]))


def test_normalize_maps_a_message_event_onto_the_wire_event() -> None:
    lark, _ = adapter()
    normalized = lark.normalize(event(), account_id="cli_app")
    assert normalized["provider"] == ChannelProvider.LARK
    assert normalized["event_id"] == "lark:om-1"
    assert normalized["peer"] == {"type": "dm", "id": "oc-1"}
    assert normalized["sender"]["id"] == "ou-9"
    # Feishu ships the text inside a JSON *string*; forwarding that raw would send the agent
    # `{"text":"hello"}` as the user's message. `id` is the platform message id the Host's
    # intake hook reads (`message.id`); a DM carries no `mentioned`.
    assert normalized["message"] == {"type": "text", "text": "hello", "id": "om-1"}


def test_group_chats_are_labelled_as_groups() -> None:
    lark, _ = adapter()
    normalized = lark.normalize(event(chat_type="group"), account_id="cli_app")
    assert normalized["peer"]["type"] == "group"


def test_a_bare_event_body_is_accepted_too() -> None:
    lark, _ = adapter()
    body = cast(dict[str, object], event()["event"])
    assert lark.normalize(body, account_id="cli_app")["event_id"] == "lark:om-1"


def media_event(message_type: str, content: dict[str, object], message_id: str = "om-2") -> dict[str, object]:
    return {
        "event": {
            "sender": {"sender_id": {"open_id": "ou-9"}},
            "message": {
                "message_id": message_id,
                "chat_id": "oc-1",
                "chat_type": "p2p",
                "message_type": message_type,
                "content": json.dumps(content),
            },
        }
    }


def test_an_image_message_points_at_the_resource_instead_of_being_dropped() -> None:
    lark, _ = adapter()
    normalized = lark.normalize(media_event("image", {"image_key": "img_v2_x"}), account_id="cli_app")
    message = cast(dict[str, object], normalized["message"])
    assert message["type"] == "image"
    refs = lark.pending_attachments(normalized)
    assert len(refs) == 1
    assert refs[0].handle == {"message_id": "om-2", "file_key": "img_v2_x", "type": "image"}
    # 宿主只按 id 认附件；provider 侧的 file_key 不该跨进程。
    attachments = cast(list[dict[str, object]], message["attachments"])
    assert attachments[0]["attachment_id"] == refs[0].attachment_id
    # 同一条消息重投必须算出同一个 id，否则装配台会被灌两份。
    again = lark.normalize(media_event("image", {"image_key": "img_v2_x"}), account_id="cli_app")
    assert lark.pending_attachments(again)[0].attachment_id == refs[0].attachment_id


def test_a_file_message_carries_the_name_the_peer_used() -> None:
    lark, _ = adapter()
    normalized = lark.normalize(
        media_event("file", {"file_key": "file_v2_y", "file_name": "报告.pdf"}),
        account_id="cli_app",
    )
    assert cast(dict[str, object], normalized["message"])["type"] == "file"
    refs = lark.pending_attachments(normalized)
    assert refs[0].name == "报告.pdf"
    assert refs[0].handle["type"] == "file"


def test_a_screenshot_with_a_caption_keeps_both_halves() -> None:
    # 图文混发在飞书里是 post；只当它"不支持"会把最常见的一种带图提问整条丢掉。
    lark, _ = adapter()
    normalized = lark.normalize(
        media_event(
            "post",
            {
                "content": [
                    [{"tag": "text", "text": "这个报错是什么意思"}],
                    [{"tag": "img", "image_key": "img_v2_z"}],
                ]
            },
        ),
        account_id="cli_app",
    )
    message = cast(dict[str, object], normalized["message"])
    assert message["text"] == "这个报错是什么意思"
    assert lark.pending_attachments(normalized)[0].handle["file_key"] == "img_v2_z"


def test_unreadable_message_types_are_reported_rather_than_dropped() -> None:
    lark, _ = adapter()
    unreadable: tuple[tuple[str, dict[str, object]], ...] = (
        ("sticker", {"file_key": "x"}),
        ("audio", {"file_key": "y"}),
        ("image", {}),
    )
    for message_type, content in unreadable:
        normalized = lark.normalize(media_event(message_type, content), account_id="cli_app")
        message = cast(dict[str, object], normalized["message"])
        # 静默丢弃的代价是对面永远在等一个不会来的回复。
        assert message["type"] == "unsupported"
        assert str(message["text"]).startswith("[对方发来")
        assert lark.pending_attachments(normalized) == []


def test_messages_the_bot_sent_itself_are_dropped() -> None:
    lark, _ = adapter()
    payload = event()
    cast(dict[str, object], cast(dict[str, object], payload["event"])["sender"])["sender_type"] = "app"
    # 开了 include_bot 类权限后机器人自己发的消息也会被推回来；不拦住就是自问自答的死循环。
    with pytest.raises(ProviderPayloadError):
        lark.normalize(payload, account_id="cli_app")


def test_events_without_a_sender_type_are_still_accepted() -> None:
    # 兼容不带该字段的事件形状（旧版 SDK / 文档示例）。
    lark, _ = adapter()
    assert lark.normalize(event(), account_id="cli_app")["event_id"] == "lark:om-1"


def test_empty_text_is_dropped_rather_than_sent_as_a_blank_turn() -> None:
    lark, _ = adapter()
    with pytest.raises(ProviderPayloadError):
        lark.normalize(event(text="   "), account_id="cli_app")


def test_send_fetches_a_token_then_posts_the_message() -> None:
    lark, transport = adapter([TOKEN_OK, TransportResponse(200, {"code": 0, "data": {"message_id": "om-out"}})])
    ack = asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert ack["provider_message_id"] == "om-out"
    send = transport.requests[1]
    headers = cast(dict[str, str], send["headers"])
    body = cast(dict[str, object], send["body"])
    assert str(send["endpoint"]).endswith("/im/v1/messages?receive_id_type=chat_id")
    assert headers["authorization"] == "Bearer t-token"
    assert body["receive_id"] == "oc-1"
    # Rich text, not plain: `msg_type: "text"` would show the agent's Markdown as source.
    assert body["msg_type"] == "post"
    assert json.loads(str(body["content"])) == {"zh_cn": {"content": [[{"tag": "md", "text": "hi"}]]}}


def test_markdown_reaches_feishu_as_markdown() -> None:
    lark, transport = adapter([TOKEN_OK, TransportResponse(200, {"code": 0, "data": {"message_id": "om-out"}})])
    reply = "## 标题\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```py\nprint(1)\n```"
    request = cast(dict[str, object], outbound())
    request["message"] = {"type": "text", "text": reply}
    asyncio.run(lark.send(request))  # type: ignore[arg-type]
    body = cast(dict[str, object], transport.requests[1]["body"])
    content = json.loads(str(body["content"]))
    # 表格 / 代码块只有 md 标签渲染得出来，且原文必须逐字送达（不能被转义或拆段）。
    assert content["zh_cn"]["content"][0][0]["text"] == reply


def test_downloading_a_resource_pairs_the_message_with_the_key() -> None:
    lark, transport = adapter([TOKEN_OK])
    transport._downloads.append(BinaryResponse(200, b"png-bytes"))
    normalized = lark.normalize(media_event("image", {"image_key": "img_v2_x"}), account_id="cli_app")
    ref = lark.pending_attachments(normalized)[0]

    data = asyncio.run(lark.fetch_attachment(ref))

    assert data == b"png-bytes"
    download = transport.downloads[0]
    # message_id 与 file_key 必须配对，否则飞书回 234003；type 决定它按图片还是文件取。
    assert str(download["endpoint"]).endswith("/im/v1/messages/om-2/resources/img_v2_x?type=image")
    assert cast(dict[str, str], download["headers"])["authorization"] == "Bearer t-token"


def test_a_failed_download_raises_instead_of_returning_empty_bytes() -> None:
    lark, transport = adapter([TOKEN_OK])
    transport._downloads.append(BinaryResponse(403, b""))
    normalized = lark.normalize(media_event("image", {"image_key": "img_v2_x"}), account_id="cli_app")
    ref = lark.pending_attachments(normalized)[0]
    with pytest.raises(ProviderPayloadError):
        asyncio.run(lark.fetch_attachment(ref))


def test_sending_an_image_uploads_it_first_then_sends_the_key() -> None:
    lark, transport = adapter(
        [
            TOKEN_OK,
            TransportResponse(200, {"code": 0, "data": {"image_key": "img_v2_out"}}),
            TransportResponse(200, {"code": 0, "data": {"message_id": "om-out"}}),
        ]
    )
    request = cast(dict[str, object], outbound())
    request["attachment_refs"] = ["a1"]
    attachment = OutboundAttachment("a1", "shot.png", "image/png", b"png-bytes")

    ack = asyncio.run(lark.send_attachment(request, attachment))  # type: ignore[arg-type]

    assert ack["status"] == "delivered"
    upload = transport.uploads[0]
    assert str(upload["endpoint"]).endswith("/im/v1/images")
    assert cast(dict[str, str], upload["fields"]) == {"image_type": "message"}
    assert upload["file_field"] == "image"
    assert upload["file_bytes"] == b"png-bytes"
    body = cast(dict[str, object], transport.requests[1]["body"])
    # 机器人只能发自己上传的资源，所以这两步的顺序不能反。
    assert body["msg_type"] == "image"
    assert json.loads(str(body["content"])) == {"image_key": "img_v2_out"}


def test_sending_a_document_uses_the_file_endpoint_with_a_declared_type() -> None:
    lark, transport = adapter(
        [
            TOKEN_OK,
            TransportResponse(200, {"code": 0, "data": {"file_key": "file_v2_out"}}),
            TransportResponse(200, {"code": 0, "data": {"message_id": "om-out"}}),
        ]
    )
    attachment = OutboundAttachment("a1", "报告.pdf", "application/pdf", b"%PDF")

    asyncio.run(lark.send_attachment(cast(dict[str, object], outbound()), attachment))  # type: ignore[arg-type]

    upload = transport.uploads[0]
    assert str(upload["endpoint"]).endswith("/im/v1/files")
    # file_type 传错的表现不是上传失败，而是"文件发出去了但对方点开预览是空的"——只有对面
    # 看得见的故障。按后缀猜具体枚举值正是踩这个坑的方式，所以一律 stream。
    assert cast(dict[str, str], upload["fields"]) == {"file_type": "stream", "file_name": "报告.pdf"}
    body = cast(dict[str, object], transport.requests[1]["body"])
    assert body["msg_type"] == "file"
    assert json.loads(str(body["content"])) == {"file_key": "file_v2_out"}


def test_a_missing_upload_scope_fails_without_retrying() -> None:
    lark, _ = adapter([TOKEN_OK, TransportResponse(403, {"code": 99991672, "msg": "no permission"})])
    attachment = OutboundAttachment("a1", "shot.png", "image/png", b"png")
    ack = asyncio.run(lark.send_attachment(cast(dict[str, object], outbound()), attachment))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    # 上传失败几乎总是缺 im:resource 权限，重试改不了它。
    assert ack["error_code"] == "CHANNEL_PROVIDER_LARK_UPLOAD_FAILED"
    assert ack["retryable"] is False


def test_token_is_cached_across_replies() -> None:
    lark, transport = adapter(
        [
            TOKEN_OK,
            TransportResponse(200, {"code": 0, "data": {"message_id": "om-1"}}),
            TransportResponse(200, {"code": 0, "data": {"message_id": "om-2"}}),
        ]
    )
    asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    # One token for two replies: re-authing per message doubles the request count and makes
    # Feishu's own rate limit the thing that breaks replies.
    assert token_requests(transport) == 1


def test_refused_credential_fails_without_retry() -> None:
    lark, transport = adapter([TransportResponse(200, {"code": 10003, "msg": "app not found"})])
    ack = asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_PROVIDER_LARK_AUTH_FAILED"
    # A rejected app credential will keep being rejected; retrying only burns quota.
    assert ack["retryable"] is False
    assert len(transport.requests) == 1


def test_error_body_with_http_200_is_still_a_failure() -> None:
    lark, _ = adapter([TOKEN_OK, TransportResponse(200, {"code": 230001, "msg": "bot not in chat"})])
    ack = asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_PROVIDER_LARK_ERROR_230001"


def test_http_failure_without_business_code_names_the_status() -> None:
    lark, _ = adapter([TOKEN_OK, TransportResponse(400, {})])
    ack = asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_LARK_ERROR_HTTP_400"


def test_server_errors_are_retryable() -> None:
    lark, _ = adapter([TOKEN_OK, TransportResponse(503, {})])
    assert asyncio.run(lark.send(outbound()))["retryable"] is True  # type: ignore[arg-type]


def test_a_revoked_token_is_dropped_so_the_next_reply_reauthenticates() -> None:
    lark, transport = adapter(
        [
            TOKEN_OK,
            TransportResponse(401, {}),
            TOKEN_OK,
            TransportResponse(200, {"code": 0, "data": {"message_id": "om-3"}}),
        ]
    )
    asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    asyncio.run(lark.send(outbound()))  # type: ignore[arg-type]
    # Without this the cached token would be reused until it expired on its own, and every
    # reply in between would fail.
    assert token_requests(transport) == 2


class FakeSenderId:
    open_id = "ou-9"
    user_id = None
    union_id = None


class FakeMessage:
    message_id = "om-7"
    chat_id = "oc-7"
    chat_type = "p2p"
    message_type = "text"
    content = json.dumps({"text": "from sdk"})


class FakeEvent:
    message = FakeMessage()
    sender = type("Sender", (), {"sender_id": FakeSenderId()})()


class FakeData:
    event = FakeEvent()


def test_sdk_events_are_converted_into_the_dict_normalize_reads() -> None:
    payload = _event_payload(FakeData())
    assert payload is not None
    lark, _ = adapter()
    normalized = lark.normalize(payload, account_id="cli_app")
    assert normalized["message"]["text"] == "from sdk"
    assert normalized["sender"]["id"] == "ou-9"


def test_an_sdk_shape_change_drops_the_message_instead_of_emitting_null_ids() -> None:
    # The typed model moves between SDK versions; an event whose ids are None would be worse
    # than a dropped message - the Host would key dedup and pairing on "null".
    assert _event_payload(object()) is None


def sdk_record(level: int, message: str) -> logging.LogRecord:
    return logging.LogRecord("Lark", level, __file__, 0, message, None, None)


def test_heartbeat_lines_are_kept_out_of_the_host_log() -> None:
    assert not _drop_heartbeat_records(sdk_record(logging.DEBUG, "ping success [conn_id=1]"))
    assert not _drop_heartbeat_records(sdk_record(logging.DEBUG, "receive pong [conn_id=1]"))


def test_wire_diagnostics_other_than_the_heartbeat_still_pass() -> None:
    kept = [
        sdk_record(logging.DEBUG, "receive message, message_type: event, message_id: m-1 [conn_id=1]"),
        sdk_record(
            logging.INFO,
            "disconnected to wss://example/ws?device_id=1&access_key=AK_EXAMPLE&ticket=TK_EXAMPLE [conn_id=1]",
        ),
        sdk_record(logging.INFO, "trying to reconnect for the 1st time [conn_id=1]"),
    ]
    assert all(_drop_heartbeat_records(record) for record in kept)
    # 放行的连接日志也不带凭据：同一 filter 链里的载荷 filter 截掉查询串。
    disconnected = kept[1]
    assert _drop_payload_records(disconnected)
    assert "disconnected to wss://example/ws" in disconnected.getMessage()
    for value in ("AK_EXAMPLE", "TK_EXAMPLE", "device_id="):
        assert value not in disconnected.getMessage()
