"""微信 ClawBot 适配器：长轮询游标、context_token 路由、媒体加解密与输入态。"""

import asyncio
import base64

import pytest

from connector_app import inbound
from connector_app.generated_inbound import ChannelProvider
from connector_app.providers import wechat_api, wechat_media
from connector_app.providers.base import AttachmentRef, OutboundAttachment, ProviderPayloadError
from connector_app.providers.wechat import WechatAdapter
from connector_app.transport import BinaryResponse, InMemoryTransport, TransportResponse

OK = TransportResponse(200, {"ret": 0, "errcode": 0})


def adapter(
    responses: list[TransportResponse] | None = None,
    downloads: list[BinaryResponse] | None = None,
    *,
    cursor: str = "",
) -> tuple[WechatAdapter, InMemoryTransport]:
    transport = InMemoryTransport(responses, downloads)
    wechat = WechatAdapter(
        transport,
        bot_id="bot-1",
        bot_token="secret-token",
        base_url="https://idc.ilink.invalid",
        cursor=cursor,
    )
    return wechat, transport


def request_body(transport: InMemoryTransport, index: int) -> dict[str, object]:
    body = transport.requests[index]["body"]
    assert isinstance(body, dict)
    return body


def message(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "message_id": 4242,
        "from_user_id": "user-9",
        "message_type": wechat_api.MESSAGE_TYPE_USER,
        "context_token": "ctx-abc",
        "item_list": [{"type": wechat_api.ITEM_TEXT, "text_item": {"text": " 你好 "}}],
    }
    return payload | overrides


def outbound(**overrides: object) -> dict[str, object]:
    request: dict[str, object] = {
        "schema_version": 1,
        "delivery_id": "delivery-1",
        "request_id": "reply:wechat:4242",
        "provider": "wechat",
        "account_id": "bot-1",
        "peer": {"type": "dm", "id": "user-9"},
        "operation": "send",
        "message": {"type": "text", "text": "hi"},
        "attachment_refs": [],
        "reply_target": {"context_token": "ctx-abc", "user_id": "user-9"},
    }
    return request | overrides


# ---- 长轮询与游标 ---------------------------------------------------------


def test_updates_advance_the_cursor_and_return_the_batch() -> None:
    wechat, transport = adapter(
        [TransportResponse(200, {"ret": 0, "get_updates_buf": "cursor-2", "msgs": [message()]})],
        cursor="cursor-1",
    )
    updates = asyncio.run(wechat.fetch_updates())
    assert [item["message_id"] for item in updates] == [4242]
    assert wechat.cursor == "cursor-2"
    assert request_body(transport, 0)["get_updates_buf"] == "cursor-1"


def test_an_empty_cursor_in_the_response_does_not_erase_our_progress() -> None:
    # 覆盖成空串等于回到起点，下一轮会把已经答过的消息全部重放一遍。
    wechat, _ = adapter([TransportResponse(200, {"ret": 0, "get_updates_buf": "", "msgs": []})], cursor="cursor-1")
    asyncio.run(wechat.fetch_updates())
    assert wechat.cursor == "cursor-1"


def test_the_poll_deadline_follows_what_the_server_asks_for() -> None:
    wechat, transport = adapter(
        [
            TransportResponse(200, {"ret": 0, "longpolling_timeout_ms": 60000, "msgs": []}),
            TransportResponse(200, {"ret": 0, "msgs": []}),
        ]
    )
    asyncio.run(wechat.fetch_updates())
    asyncio.run(wechat.fetch_updates())
    # 首轮用默认值，之后跟随服务端；跟不上就是每轮都以客户端超时收场。
    assert transport.requests[0]["timeout_seconds"] == pytest.approx(45.0)
    assert transport.requests[1]["timeout_seconds"] == pytest.approx(70.0)


def test_a_revoked_token_is_reported_as_its_own_failure() -> None:
    wechat, _ = adapter([TransportResponse(200, {"ret": wechat_api.STALE_TOKEN_ERRCODE})])
    with pytest.raises(wechat_api.StaleTokenError):
        asyncio.run(wechat.fetch_updates())


def test_request_headers_carry_the_bearer_token_and_client_identity() -> None:
    wechat, transport = adapter([TransportResponse(200, {"ret": 0, "msgs": []})])
    asyncio.run(wechat.fetch_updates())
    headers = transport.requests[0]["headers"]
    assert isinstance(headers, dict)
    assert headers["Authorization"] == "Bearer secret-token"
    assert headers["AuthorizationType"] == "ilink_bot_token"
    assert headers["iLink-App-Id"] == wechat_api.APP_ID
    # X-WECHAT-UIN 是 base64(十进制随机数)，形状是协议的一部分。
    assert base64.b64decode(headers["X-WECHAT-UIN"]).decode("ascii").isdigit()


# ---- 入站归一化 -----------------------------------------------------------


def test_normalize_maps_a_text_message_onto_the_wire_event() -> None:
    wechat, _ = adapter()
    event = wechat.normalize(message(), account_id="bot-1")
    assert event["provider"] == ChannelProvider.WECHAT
    assert event["event_id"] == "wechat:4242"
    assert event["peer"] == {"type": "dm", "id": "user-9"}
    assert event["sender"]["id"] == "user-9"
    assert event["message"] == {"type": "text", "text": "你好"}


def test_the_context_token_rides_along_to_the_reply_target() -> None:
    # 回复缺了它服务端不报错，消息只是飘到别处——一种只有对面才看得见的故障。
    wechat, _ = adapter()
    event = wechat.normalize(message(), account_id="bot-1")
    assert event["reply_target"] == {"context_token": "ctx-abc", "user_id": "user-9"}


def test_our_own_messages_are_dropped_rather_than_answered() -> None:
    wechat, _ = adapter()
    with pytest.raises(ProviderPayloadError):
        wechat.normalize(message(message_type=wechat_api.MESSAGE_TYPE_BOT), account_id="bot-1")


def test_recalled_messages_are_dropped() -> None:
    wechat, _ = adapter()
    with pytest.raises(ProviderPayloadError):
        wechat.normalize(message(delete_time_ms=1700000000000), account_id="bot-1")


def test_a_message_without_a_sender_is_refused() -> None:
    wechat, _ = adapter()
    with pytest.raises(ProviderPayloadError):
        wechat.normalize({"message_id": 1, "item_list": []}, account_id="bot-1")


def test_an_oversized_payload_is_refused_before_it_is_parsed() -> None:
    wechat, _ = adapter()
    with pytest.raises(ProviderPayloadError):
        wechat.normalize(message(padding="x" * (256 * 1024 + 1)), account_id="bot-1")


def test_a_voice_message_uses_the_transcript_the_server_already_made() -> None:
    # 有转写就不必下载音频，也就不必引入 SILK 解码。
    wechat, _ = adapter()
    payload = message(item_list=[{"type": wechat_api.ITEM_VOICE, "voice_item": {"text": "念出来的内容"}}])
    assert wechat.normalize(payload, account_id="bot-1")["message"] == {
        "type": "text",
        "text": "念出来的内容",
    }


def test_an_unreadable_message_says_so_instead_of_arriving_empty() -> None:
    wechat, _ = adapter()
    payload = message(item_list=[{"type": 99}])
    assert wechat.normalize(payload, account_id="bot-1")["message"]["type"] == "unsupported"


def test_an_image_message_becomes_an_attachment_ref() -> None:
    wechat, _ = adapter()
    payload = message(
        item_list=[
            {
                "type": wechat_api.ITEM_IMAGE,
                "image_item": {"media": {"encrypt_query_param": "p-1"}, "aeskey": "0" * 32},
            }
        ]
    )
    event = wechat.normalize(payload, account_id="bot-1")
    assert event["message"]["type"] == "image"
    refs = wechat.pending_attachments(event)
    assert [ref.attachment_id for ref in refs] == ["wechat-image-4242-0"]
    assert refs[0].handle["encrypt_query_param"] == "p-1"


# ---- 出站 -----------------------------------------------------------------


def test_a_reply_is_addressed_by_context_token() -> None:
    wechat, transport = adapter([OK])
    ack = asyncio.run(wechat.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    msg = request_body(transport, 0)["msg"]
    assert isinstance(msg, dict)
    assert msg["context_token"] == "ctx-abc"
    assert msg["to_user_id"] == "user-9"
    assert msg["item_list"] == [{"type": wechat_api.ITEM_TEXT, "text_item": {"text": "hi"}}]


def test_a_long_reply_is_split_into_sendable_chunks() -> None:
    wechat, transport = adapter([OK, OK])
    ack = asyncio.run(wechat.send(outbound(message={"type": "text", "text": "x" * 5000})))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    assert len(transport.requests) == 2


def test_a_failed_chunk_fails_the_whole_reply() -> None:
    # 半条回复比没有回复更难排查：对面会以为那就是全部答案。
    wechat, _ = adapter([OK, TransportResponse(200, {"ret": 500})])
    ack = asyncio.run(wechat.send(outbound(message={"type": "text", "text": "x" * 5000})))  # type: ignore[arg-type]
    assert ack["status"] == "failed"


def test_a_reply_with_no_addressable_peer_fails_without_retry() -> None:
    wechat, transport = adapter()
    request = outbound(peer={"type": "dm", "id": ""}, reply_target={})
    ack = asyncio.run(wechat.send(request))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_WECHAT_NO_PEER"
    assert ack["retryable"] is False
    assert transport.requests == []


def test_a_revoked_token_is_never_retried() -> None:
    # 重扫码之前重试都是白搭，而且会让服务端更确定这是个坏客户端。
    wechat, _ = adapter([TransportResponse(200, {"errcode": wechat_api.STALE_TOKEN_ERRCODE})])
    ack = asyncio.run(wechat.send(outbound()))  # type: ignore[arg-type]
    assert ack["error_code"] == "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE"
    assert ack["retryable"] is False


def test_an_error_body_behind_http_200_is_not_reported_as_delivered() -> None:
    wechat, _ = adapter([TransportResponse(200, {"ret": 300001})])
    ack = asyncio.run(wechat.send(outbound()))  # type: ignore[arg-type]
    assert ack["status"] == "failed"


# ---- 媒体 -----------------------------------------------------------------


def test_sending_an_image_encrypts_it_and_references_the_upload() -> None:
    wechat, transport = adapter(
        [TransportResponse(200, {"ret": 0, "upload_full_url": "https://cdn.invalid/up", "upload_param": "up-1"}), OK],
        [BinaryResponse(200, b"", {"x-encrypted-param": "dl-1"})],
    )
    attachment = OutboundAttachment("a1", "shot.png", "image/png", b"\x89PNG\r\n\x1a\nbody")
    ack = asyncio.run(wechat.send_attachment(outbound(), attachment))  # type: ignore[arg-type]
    assert ack["status"] == "delivered"
    # 明文绝不能出现在 CDN 上：服务端只转发密文，加密是客户端的事。
    posted = transport.byte_posts[0]["data"]
    assert isinstance(posted, bytes)
    assert attachment.data not in posted
    item = transport.requests[1]["body"]["msg"]["item_list"][0]  # type: ignore[index]
    assert item["type"] == wechat_api.ITEM_IMAGE
    assert item["image_item"]["media"]["encrypt_query_param"] == "dl-1"


def test_a_cdn_upload_that_returns_no_parameter_is_a_failure() -> None:
    # 参数拿不到就没人能引用这份字节；报成功等于让对面收到一条空消息。
    wechat, _ = adapter(
        [TransportResponse(200, {"ret": 0, "upload_full_url": "https://cdn.invalid/up"})],
        [BinaryResponse(200, b"", {})],
    )
    ack = asyncio.run(wechat.send_attachment(outbound(), OutboundAttachment("a1", "a.bin", "", b"bytes")))  # type: ignore[arg-type]
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_PROVIDER_WECHAT_CDN_UPLOAD_NO_PARAM"


def test_a_downloaded_image_is_decrypted_with_the_key_from_the_message() -> None:
    key = wechat_media.new_aes_key()
    plaintext = b"\x89PNG\r\n\x1a\nreal-bytes"
    wechat, _ = adapter(downloads=[BinaryResponse(200, wechat_media.encrypt(plaintext, key))])
    ref = AttachmentRef("a1", {"kind": "image", "encrypt_query_param": "p", "aes_key": key.hex()})
    assert asyncio.run(wechat.fetch_attachment(ref)) == plaintext


def test_an_image_is_named_from_its_bytes_because_wechat_sends_no_filename() -> None:
    # 宿主按后缀判断是否交给视觉模型，猜错等于模型看不到这张图。
    wechat, _ = adapter()
    ref = AttachmentRef("a1", {"kind": "image"})
    assert wechat.describe_attachment(ref, b"\x89PNG\r\n\x1a\nx") == ("image.png", "image/png")
    assert wechat.describe_attachment(ref, b"\xff\xd8\xff\xe0x") == ("image.jpg", "image/jpeg")


def test_the_three_shapes_of_aes_key_all_decode_to_the_same_bytes() -> None:
    key = bytes(range(16))
    assert wechat_media.parse_aes_key(key.hex()) == key
    assert wechat_media.parse_aes_key(base64.b64encode(key).decode()) == key
    assert wechat_media.parse_aes_key(wechat_media.outbound_aes_key(key)) == key


def test_a_wrong_key_is_refused_rather_than_yielding_garbage() -> None:
    ciphertext = wechat_media.encrypt(b"payload", wechat_media.new_aes_key())
    with pytest.raises(ProviderPayloadError):
        wechat_media.decrypt(ciphertext, wechat_media.new_aes_key())


def test_an_oversized_download_is_refused() -> None:
    handle = {"kind": "image", "aes_key": ""}
    oversized = BinaryResponse(200, b"x" * (wechat_media.MAX_MEDIA_BYTES + 1))
    with pytest.raises(ProviderPayloadError):
        wechat_media.decode_download(oversized, handle)


def test_the_upload_body_hashes_the_plaintext_not_the_ciphertext() -> None:
    # 服务端用它做去重与完整性校验，算成密文的会被直接拒。
    body = wechat_media.upload_body(
        filekey="fk",
        media_type=wechat_api.UPLOAD_FILE,
        to_user_id="user-9",
        plaintext=b"abc",
        aes_key=bytes(16),
    )
    assert body["rawfilemd5"] == "900150983cd24fb0d6963f7d28e17f72"
    assert body["rawsize"] == 3
    assert body["filesize"] == 16


# ---- 输入态 ---------------------------------------------------------------


def test_typing_fetches_a_ticket_once_and_reuses_it() -> None:
    wechat, transport = adapter([TransportResponse(200, {"ret": 0, "typing_ticket": "tk-1"}), OK, OK])
    asyncio.run(wechat.set_typing("user-9", active=True))
    asyncio.run(wechat.set_typing("user-9", active=False))
    # ticket 的有效期以小时计；每次输入都换一次等于把请求量翻倍。
    assert [str(item["endpoint"]).rsplit("/", 1)[-1] for item in transport.requests] == [
        "getconfig",
        "sendtyping",
        "sendtyping",
    ]
    assert request_body(transport, 1)["status"] == 1
    assert request_body(transport, 2)["status"] == 2


def test_a_failing_typing_signal_is_swallowed() -> None:
    # 它是锦上添花，任何一次失败都不该拖住这一轮的回复。
    wechat, _ = adapter([TransportResponse(500, {})])
    asyncio.run(wechat.set_typing("user-9", active=True))


# ---- 监听循环 -------------------------------------------------------------


def run_poll(wechat: WechatAdapter, *, rounds: int = 1) -> tuple[list[dict[str, object]], list[str], list[str]]:
    forwarded: list[dict[str, object]] = []
    degraded: list[str] = []
    cursors: list[str] = []
    stopping = asyncio.Event()
    remaining = rounds

    async def sleep(_seconds: float) -> None:
        stopping.set()

    def forward(payload: dict[str, object]) -> None:
        nonlocal remaining
        forwarded.append(payload)
        remaining -= 1
        if remaining <= 0:
            stopping.set()

    asyncio.run(
        inbound.poll_wechat(
            wechat,
            forward=forward,
            degrade=degraded.append,
            sleep=sleep,
            stopping=stopping,
            report_cursor=cursors.append,
        )
    )
    return forwarded, degraded, cursors


def test_the_listener_forwards_updates_and_reports_the_cursor() -> None:
    wechat, _ = adapter(
        [
            OK,  # notifystart
            TransportResponse(200, {"ret": 0, "get_updates_buf": "cursor-2", "msgs": [message()]}),
            OK,  # notifystop
        ]
    )
    forwarded, degraded, cursors = run_poll(wechat)
    assert [item["message_id"] for item in forwarded] == [4242]
    # 游标只上报，落盘在宿主：连接器是这对进程里不可信的一半。
    assert cursors == ["cursor-2"]
    assert degraded == []


def test_the_listener_reports_the_cursor_even_when_nothing_arrived() -> None:
    wechat, _ = adapter(
        [
            OK,
            TransportResponse(200, {"ret": 0, "get_updates_buf": "cursor-2", "msgs": []}),
            TransportResponse(200, {"ret": 0, "get_updates_buf": "cursor-3", "msgs": [message()]}),
            OK,
        ]
    )
    _, _, cursors = run_poll(wechat)
    # 空轮次也在推进"我已经看到这里了"；跳过它们会让重启后重放一批答过的消息。
    assert cursors == ["cursor-2", "cursor-3"]


def test_the_listener_parks_the_account_when_the_token_is_revoked() -> None:
    wechat, _ = adapter([OK, TransportResponse(200, {"ret": wechat_api.STALE_TOKEN_ERRCODE}), OK])
    _, degraded, _ = run_poll(wechat)
    assert degraded == ["CHANNEL_PROVIDER_WECHAT_TOKEN_STALE"]


def test_the_listener_backs_off_on_a_transport_failure() -> None:
    wechat, _ = adapter([OK, TransportResponse(503, {}), OK])
    _, degraded, _ = run_poll(wechat)
    assert degraded == ["CHANNEL_PROVIDER_UNAVAILABLE"]


def test_the_listener_announces_and_withdraws_presence() -> None:
    wechat, transport = adapter([OK, TransportResponse(200, {"ret": 0, "msgs": []}), OK])
    run_poll(wechat)
    endpoints = [str(item["endpoint"]).rsplit("/", 1)[-1] for item in transport.requests]
    # 干净停止时对面不该继续看到一个"在线"的机器人。
    assert endpoints[0] == "notifystart"
    assert endpoints[-1] == "notifystop"


def test_a_state_frame_carries_the_cursor_to_the_host() -> None:
    from connector_app.providers import registry

    # 游标上报的组装随 AccountContext 搬进了 registry（`cursor_reporter`）。
    frames: list[tuple[str, dict[str, object]]] = []
    report = registry.cursor_reporter(lambda kind, payload: frames.append((kind, payload)), "wechat", "bot-1")
    report("cursor-9")
    # 空游标什么都不说明，发出去只会让宿主把有效进度覆盖掉。
    report("")
    assert frames == [
        ("state", {"schema_version": 1, "provider": "wechat", "account_id": "bot-1", "cursor": "cursor-9"})
    ]
