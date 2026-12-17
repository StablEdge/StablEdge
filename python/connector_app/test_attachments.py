"""附件字节的两向搬运：切块、攒回、以及"字节走在事件前面"这条顺序。"""

import asyncio
import base64
from typing import Any, cast

from connector_app import attachments
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.providers.base import AttachmentRef, ProviderPayloadError


def event(message: dict[str, Any]) -> ChannelInboundEvent:
    return cast(
        ChannelInboundEvent,
        {
            "schema_version": 1,
            "event_id": "lark:om-1",
            "provider": "lark",
            "account_id": "cli_app",
            "peer": {"type": "dm", "id": "oc-1"},
            "sender": {"id": "ou-9"},
            "message": message,
            "reply_target": {"message_id": "om-1"},
            "received_at": 1,
        },
    )


def image_message(*ids: str) -> dict[str, Any]:
    return {
        "type": "image",
        "text": "",
        "attachments": [{"attachment_id": item, "name": "shot.png"} for item in ids],
        "refs": [AttachmentRef(attachment_id=item, handle={"file_key": item}) for item in ids],
    }


def test_chunks_cover_the_bytes_and_only_the_last_one_is_final() -> None:
    data = b"x" * (attachments.CHUNK_BYTES + 10)
    produced = attachments.chunks("a1", "big.bin", "application/octet-stream", data)
    assert len(produced) == 2
    assert [chunk["is_final"] for chunk in produced] == [False, True]
    assert [chunk["seq"] for chunk in produced] == [0, 1]
    rebuilt = b"".join(base64.b64decode(str(chunk["data_b64"])) for chunk in produced)
    assert rebuilt == data
    assert produced[0]["total_bytes"] == len(data)


def test_an_empty_attachment_still_produces_a_final_chunk() -> None:
    # 不发这一块的话宿主会一直等 is_final，那份附件永远装配不完。
    produced = attachments.chunks("a1", "empty.txt", "text/plain", b"")
    assert len(produced) == 1
    assert produced[0]["is_final"] is True


def test_the_event_goes_out_after_every_chunk_it_references() -> None:
    emitted: list[tuple[str, dict[str, Any]]] = []

    async def fetch(ref: AttachmentRef) -> bytes:
        return b"png-bytes"

    asyncio.run(
        attachments.forward_with_attachments(
            event=event(image_message("a1")),
            refs=[AttachmentRef(attachment_id="a1", handle={}, name="shot.png", mime_type="image/png")],
            fetch=fetch,
            emit=lambda kind, payload: emitted.append((kind, payload)),
        )
    )

    # 反过来的话宿主会看到一条指向"还没到"的附件的消息。
    assert [kind for kind, _ in emitted] == ["attachment", "inbound"]
    assert emitted[0][1]["attachment_id"] == "a1"


def test_a_failed_download_drops_that_attachment_but_keeps_the_message() -> None:
    emitted: list[tuple[str, dict[str, Any]]] = []

    async def fetch(ref: AttachmentRef) -> bytes:
        if ref.attachment_id == "a1":
            raise ProviderPayloadError("CHANNEL_PROVIDER_LARK_DOWNLOAD_FAILED")
        return b"ok"

    message = image_message("a1", "a2")
    message["text"] = "看这两张"
    asyncio.run(
        attachments.forward_with_attachments(
            event=event(message),
            refs=[
                AttachmentRef(attachment_id="a1", handle={}),
                AttachmentRef(attachment_id="a2", handle={}),
            ],
            fetch=fetch,
            emit=lambda kind, payload: emitted.append((kind, payload)),
        )
    )

    kinds = [kind for kind, _ in emitted]
    assert kinds == ["attachment", "inbound"]
    kept = emitted[-1][1]["message"]["attachments"]
    # 留着一个宿主永远等不到字节的引用，只会让那条消息卡成半份。
    assert [item["attachment_id"] for item in kept] == ["a2"]
    assert emitted[-1][1]["message"]["text"] == "看这两张"


def test_losing_every_attachment_of_a_captionless_message_says_so() -> None:
    emitted: list[tuple[str, dict[str, Any]]] = []

    async def fetch(ref: AttachmentRef) -> bytes:
        raise ProviderPayloadError("CHANNEL_PROVIDER_LARK_DOWNLOAD_FAILED")

    asyncio.run(
        attachments.forward_with_attachments(
            event=event(image_message("a1")),
            refs=[AttachmentRef(attachment_id="a1", handle={})],
            fetch=fetch,
            emit=lambda kind, payload: emitted.append((kind, payload)),
        )
    )

    message = emitted[-1][1]["message"]
    assert message["type"] == "unsupported"
    assert "attachments" not in message
    assert str(message["text"]).startswith("[对方发来")


def test_provider_handles_never_cross_to_the_host() -> None:
    wire = attachments.wire_event(event(image_message("a1")), ["a1"])
    message = cast(dict[str, Any], wire["message"])
    # refs 里是 message id 与 file key：既不该跨进程，也序列化不了。
    assert "refs" not in message
    assert message["attachments"][0]["attachment_id"] == "a1"


def test_outbound_chunks_reassemble_in_arrival_order() -> None:
    buffer = attachments.OutboundBuffer()
    for chunk in attachments.chunks("a1", "shot.png", "image/png", b"hello world"):
        buffer.accept(chunk)
    taken = buffer.take(["a1"])
    assert len(taken) == 1
    assert taken[0].data == b"hello world"
    assert taken[0].name == "shot.png"
    assert taken[0].mime_type == "image/png"
    # 取走即出台：同一份不会被两次投递用两次。
    assert buffer.take(["a1"]) == []
    assert buffer.pending == 0


def test_an_undelivered_attachment_is_reported_as_missing_not_as_empty() -> None:
    buffer = attachments.OutboundBuffer()
    assert buffer.take(["never-sent"]) == []


def test_a_corrupt_chunk_drops_the_whole_attachment() -> None:
    buffer = attachments.OutboundBuffer()
    buffer.accept(attachments.chunks("a1", "shot.png", "image/png", b"hi")[0])
    buffer.accept({"attachment_id": "a1", "data_b64": "!!!not-base64!!!"})
    # 半份坏字节发出去比不发更糟：对方收到一个打不开的文件。
    assert buffer.take(["a1"]) == []


def test_the_outbound_buffer_is_bounded() -> None:
    buffer = attachments.OutboundBuffer()
    for index in range(attachments.MAX_PENDING_OUTBOUND + 4):
        buffer.accept(attachments.chunks(f"a{index}", "x.bin", "", b"x")[0])
    assert buffer.pending == attachments.MAX_PENDING_OUTBOUND
