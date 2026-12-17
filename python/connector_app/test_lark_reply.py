"""飞书出站：挂在原消息下回复、拒绝时降级为普通发送、dedupe_key → uuid。"""

import asyncio
import hashlib
from typing import cast

import pytest

from connector_app import generated_outbound as outbound_wire
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import lark_constants as lc
from connector_app.providers.base import OutboundAttachment
from connector_app.providers.lark import API_ROOT, LarkAdapter
from connector_app.transport import InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"code": 0, "tenant_access_token": "t-token", "expire": 7200})
SENT = TransportResponse(200, {"code": 0, "data": {"message_id": "om-out"}})


def host_dedupe_key(trigger_id: str, effect_kind: str) -> str:
    """宿主的算法参考（协议 outbound-request 的 message.dedupe_key 描述）：sha256 十六进制。"""
    return hashlib.sha256(f"{trigger_id}:{effect_kind}".encode()).hexdigest()


DEDUPE_KEY = host_dedupe_key("lark:om-1", "reply")


def request(
    *, reply_in_thread: bool | None = None, dedupe_key: str | None = None, target: str | None = "om-1"
) -> ChannelOutboundRequest:
    message: dict[str, object] = {"type": "text", "text": "hi"}
    if reply_in_thread is not None:
        outbound_wire.set_message_reply_in_thread(message, reply_in_thread)
    if dedupe_key is not None:
        outbound_wire.set_message_dedupe_key(message, dedupe_key)
    reply_target: dict[str, object] = {}
    if target is not None:
        outbound_wire.set_reply_target_message_id(reply_target, target)
    return cast(
        ChannelOutboundRequest,
        {
            "schema_version": 1,
            "delivery_id": "delivery-1",
            "request_id": "reply:lark:om-1",
            "provider": "lark",
            "account_id": "cli_app",
            "peer": {"type": "group", "id": "oc-1"},
            "operation": "send",
            "message": message,
            "attachment_refs": [],
            "reply_target": reply_target,
        },
    )


def adapter(responses: list[TransportResponse]) -> tuple[LarkAdapter, InMemoryTransport]:
    transport = InMemoryTransport([TOKEN_OK, *responses])
    return LarkAdapter(transport, "cli_app", "app-secret"), transport


def posts(transport: InMemoryTransport) -> list[dict[str, object]]:
    return [entry for entry in transport.requests if "tenant_access_token" not in str(entry["endpoint"])]


def test_the_reference_key_matches_a_fixed_fixture() -> None:
    # 与宿主同一夹具：改了任一端的算法这里就会红。
    assert host_dedupe_key("lark:om-1", "reply") == hashlib.sha256(b"lark:om-1:reply").hexdigest()
    assert len(DEDUPE_KEY) == 64


def test_reply_mode_posts_under_the_original_message_with_a_truncated_uuid() -> None:
    lark, transport = adapter([SENT])
    ack = asyncio.run(lark.send(request(reply_in_thread=True, dedupe_key=DEDUPE_KEY)))
    assert ack["status"] == "delivered"
    [call] = posts(transport)
    assert call["method"] == "POST"
    assert call["endpoint"] == f"{API_ROOT}{lc.PATH_MESSAGES}/om-1{lc.REPLY_SUFFIX}"
    body = cast(dict[str, object], call["body"])
    assert body["uuid"] == DEDUPE_KEY[: lc.UUID_MAX_CHARS]
    assert len(str(body["uuid"])) == lc.UUID_MAX_CHARS
    assert "receive_id" not in body
    assert body["msg_type"] == "post"


#: 原消息回复不了的四种情况（飞书回复接口错误码表），加上只在话题回复时出现的 230071 / 230072。
REFUSALS = [
    pytest.param(230_011, id="230011-recalled"),
    pytest.param(230_110, id="230110-deleted"),
    pytest.param(230_050, id="230050-invisible"),
    pytest.param(230_111, id="230111-self-destructing"),
    pytest.param(230_071, id="230071-thread-unsupported"),
    pytest.param(230_072, id="230072-aggregated"),
]


def test_the_fallback_set_is_exactly_the_tested_refusals() -> None:
    assert lc.REPLY_FALLBACK_CODES == {p.values[0] for p in REFUSALS}


@pytest.mark.parametrize("refusal", REFUSALS)
def test_a_refused_reply_falls_back_to_the_chat_with_the_same_uuid(refusal: int) -> None:
    lark, transport = adapter([TransportResponse(400, {"code": refusal}), SENT])
    ack = asyncio.run(lark.send(request(reply_in_thread=True, dedupe_key=DEDUPE_KEY)))
    assert ack["status"] == "delivered"
    assert ack["provider_message_id"] == "om-out"
    reply, fallback = posts(transport)
    assert str(reply["endpoint"]).endswith(lc.REPLY_SUFFIX)
    assert str(fallback["endpoint"]).endswith(f"{lc.PATH_MESSAGES}{lc.SEND_QUERY}")
    reply_body = cast(dict[str, object], reply["body"])
    fallback_body = cast(dict[str, object], fallback["body"])
    # 我们调 /reply 从不传 reply_in_thread（不开话题），230071 / 230072 正常不会出现。
    assert "reply_in_thread" not in reply_body
    assert fallback_body["receive_id"] == "oc-1"
    assert fallback_body["uuid"] == reply_body["uuid"] == DEDUPE_KEY[: lc.UUID_MAX_CHARS]


def test_other_reply_failures_are_reported_not_rerouted() -> None:
    lark, transport = adapter([TransportResponse(400, {"code": 230_002})])
    ack = asyncio.run(lark.send(request(reply_in_thread=True)))
    assert ack["status"] == "failed"
    assert ack["error_code"] == "CHANNEL_PROVIDER_LARK_ERROR_230002"
    assert len(posts(transport)) == 1


def test_two_adapters_derive_the_same_uuid_from_the_same_key() -> None:
    # 多设备 / 重启后的另一个实例：只要宿主给的 key 一样，飞书就能去重。
    first, first_transport = adapter([SENT])
    second, second_transport = adapter([SENT])
    asyncio.run(first.send(request(dedupe_key=DEDUPE_KEY)))
    asyncio.run(second.send(request(dedupe_key=DEDUPE_KEY)))
    [one] = posts(first_transport)
    [two] = posts(second_transport)
    assert cast(dict[str, object], one["body"])["uuid"] == cast(dict[str, object], two["body"])["uuid"]


def test_a_retry_with_a_new_delivery_id_keeps_the_uuid() -> None:
    lark, transport = adapter([TransportResponse(500, {}), SENT])
    first = request(dedupe_key=DEDUPE_KEY)
    retry = request(dedupe_key=DEDUPE_KEY)
    retry["delivery_id"] = "delivery-2"
    assert asyncio.run(lark.send(first))["retryable"] is True
    assert asyncio.run(lark.send(retry))["status"] == "delivered"
    uuids = [cast(dict[str, object], call["body"])["uuid"] for call in posts(transport)]
    assert uuids == [DEDUPE_KEY[: lc.UUID_MAX_CHARS]] * 2


def test_without_reply_mode_or_key_the_plain_send_is_unchanged() -> None:
    lark, transport = adapter([SENT])
    asyncio.run(lark.send(request(reply_in_thread=False)))
    [call] = posts(transport)
    assert str(call["endpoint"]).endswith(f"{lc.PATH_MESSAGES}{lc.SEND_QUERY}")
    assert "uuid" not in cast(dict[str, object], call["body"])


def test_reply_mode_without_a_target_sends_to_the_chat() -> None:
    lark, transport = adapter([SENT])
    asyncio.run(lark.send(request(reply_in_thread=True, target=None)))
    [call] = posts(transport)
    assert str(call["endpoint"]).endswith(lc.SEND_QUERY)


def test_edit_ignores_reply_mode_and_never_sends_a_uuid() -> None:
    lark, transport = adapter([SENT])
    edit = request(reply_in_thread=True, dedupe_key=DEDUPE_KEY)
    edit["operation"] = "edit"
    edit["message"]["target_message_id"] = "om-out"
    asyncio.run(lark.edit(edit))
    [call] = posts(transport)
    assert call["method"] == "PUT"
    assert call["endpoint"] == f"{API_ROOT}{lc.PATH_MESSAGES}/om-out"
    assert "uuid" not in cast(dict[str, object], call["body"])


def test_attachments_use_the_same_reply_path() -> None:
    upload = TransportResponse(200, {"code": 0, "data": {"image_key": "img_v2_up"}})
    transport = InMemoryTransport([TOKEN_OK, upload, SENT])
    lark = LarkAdapter(transport, "cli_app", "app-secret")
    attachment = OutboundAttachment(attachment_id="att-1", name="a.png", mime_type="image/png", data=b"png")
    asyncio.run(lark.send_attachment(request(reply_in_thread=True, dedupe_key=DEDUPE_KEY), attachment))
    sends = [entry for entry in posts(transport) if entry["method"] == "POST"]
    assert str(sends[-1]["endpoint"]).endswith(f"/om-1{lc.REPLY_SUFFIX}")
