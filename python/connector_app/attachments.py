"""附件字节在这对进程之间的搬运：入站切块上送，出站按块攒回。

# 为什么是分块帧而不是共享目录

连接器是这对进程里不可信的一半。让它自己写盘，文件名与大小就都由它说了算；走帧则宿主是唯一
的写盘者。代价是 base64 的 33% 膨胀，在一条本机管道上无所谓。

# 入站：字节走在事件前面

先把每一块发完，最后才发那条引用它们的入站事件。反过来的话宿主会看到一条指向"还没到"的附件
的消息。宿主那边字节只在内存里，**只有会话获准后才落盘**。

# 出站：宿主先 attach 再 deliver

同一个顺序反过来用：宿主先用 ``attach`` 控制帧把块发完，再发 ``deliver``。这里只按
``attachment_id`` 攒着，等 deliver 时交给适配器上传。
"""

import base64
import sys
from collections.abc import Awaitable, Callable

from connector_app.generated_frame import ConnectorFrameKind
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.providers.base import AttachmentRef, OutboundAttachment, ProviderPayloadError

#: 每块的原始字节数；base64 后约 256 KiB，宿主的单行上限是 512 KiB。
CHUNK_BYTES = 192 * 1024
#: 单个附件的字节上限，与宿主 `channel::attachments::MAX_ATTACHMENT_BYTES` 同值。
MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024
#: 同时攒着的出站附件数上限；宿主每次投递只会带一个，留点余量给并发投递。
MAX_PENDING_OUTBOUND = 8

EmitFrame = Callable[[str, dict[str, object]], None]
#: 下载完成后回报 ``(文件名, mime)``；见 ``forward_with_attachments``。
Describe = Callable[[AttachmentRef, bytes], tuple[str, str]]


class OutboundBuffer:
    """宿主 → 连接器方向的分块缓冲。"""

    def __init__(self) -> None:
        self._pending: dict[str, OutboundAttachment] = {}

    def accept(self, payload: dict[str, object]) -> None:
        attachment_id = payload.get("attachment_id")
        data_b64 = payload.get("data_b64")
        if not isinstance(attachment_id, str) or not attachment_id or not isinstance(data_b64, str):
            return
        try:
            chunk = base64.b64decode(data_b64, validate=True)
        except (ValueError, TypeError):
            self._pending.pop(attachment_id, None)
            return
        existing = self._pending.get(attachment_id)
        if existing is None:
            if len(self._pending) >= MAX_PENDING_OUTBOUND:
                # 最早的那份先走：宿主投递失败时不会来收尾，留着只会占内存。
                self._pending.pop(next(iter(self._pending)))
            name = payload.get("name")
            mime = payload.get("mime_type")
            existing = OutboundAttachment(
                attachment_id=attachment_id,
                name=name if isinstance(name, str) else "",
                mime_type=mime if isinstance(mime, str) else "",
            )
            self._pending[attachment_id] = existing
        if len(existing.data) + len(chunk) > MAX_ATTACHMENT_BYTES:
            self._pending.pop(attachment_id, None)
            return
        existing.data += chunk

    def take(self, attachment_ids: list[str]) -> list[OutboundAttachment]:
        return [
            attachment
            for attachment in (self._pending.pop(attachment_id, None) for attachment_id in attachment_ids)
            if attachment is not None and attachment.data
        ]

    @property
    def pending(self) -> int:
        return len(self._pending)


def chunks(attachment_id: str, name: str, mime_type: str, data: bytes) -> list[dict[str, object]]:
    """一份字节 → 若干分块帧载荷。空字节也发一块，否则宿主永远等不到 ``is_final``。"""
    total = len(data)
    windows = [data[start : start + CHUNK_BYTES] for start in range(0, total, CHUNK_BYTES)] or [b""]
    return [
        {
            "schema_version": 1,
            "attachment_id": attachment_id,
            "seq": index,
            "is_final": index == len(windows) - 1,
            "name": name,
            "mime_type": mime_type,
            "total_bytes": total,
            "data_b64": base64.b64encode(window).decode("ascii"),
        }
        for index, window in enumerate(windows)
    ]


async def forward_with_attachments(
    *,
    event: ChannelInboundEvent,
    refs: list[AttachmentRef],
    fetch: Callable[[AttachmentRef], Awaitable[bytes]],
    emit: EmitFrame,
    describe: Describe | None = None,
) -> None:
    """下载这条消息的附件、按块上送，最后才发入站事件。

    某个附件取不到就把它从事件里摘掉（其余照走）：一张图挂了不该让整条消息消失，而留着一个
    宿主永远等不到字节的引用，只会让那条消息在装配台上卡成半份。

    ``describe`` 让适配器在**拿到字节之后**再定文件名与 mime。有的渠道（微信的图片消息）根本
    不带文件名，只能按内容认；名字对不上的代价不是显示难看，是宿主按后缀判断时把图当成了普通
    文件。
    """
    delivered: list[str] = []
    named: dict[str, str] = {}
    for ref in refs:
        try:
            data = await fetch(ref)
        except Exception as error:
            # 吞掉是对的（一个附件挂了不该拖垮整条消息），但必须留痕：打包版缺 cryptography 时，
            # 微信的每一张图都死在这里，而对面与桌面端只看到一句"附件没能取到"。
            # 只记类型与错误码，不记异常全文——下载 URL 里带着加密参数。
            _trace_fetch_failure(ref, error)
            continue
        if not data or len(data) > MAX_ATTACHMENT_BYTES:
            continue
        name, mime_type = describe(ref, data) if describe else (ref.name, ref.mime_type)
        for chunk in chunks(ref.attachment_id, name, mime_type, data):
            emit(ConnectorFrameKind.ATTACHMENT, chunk)
        delivered.append(ref.attachment_id)
        named[ref.attachment_id] = name
    emit(ConnectorFrameKind.INBOUND, wire_event(event, delivered, named))


def wire_event(
    event: ChannelInboundEvent,
    delivered: list[str],
    named: dict[str, str] | None = None,
) -> dict[str, object]:
    """事件的可上送形态：只留成功送达的附件，并摘掉 provider 侧句柄。

    ``refs`` 是连接器内部用的（里面是 message id 与 file key），既不该跨进程，也序列化不了。

    ``named`` 是下载后才定下的文件名，要盖回事件里：分块帧与事件对同一个附件必须叫同一个名
    字，否则宿主装配出的文件名和它在消息里看到的对不上。
    """
    wire = dict(event)
    message = wire.get("message")
    if not isinstance(message, dict):
        return wire
    message = dict(message)
    message.pop("refs", None)
    attachments = message.get("attachments")
    if isinstance(attachments, list):
        kept = [
            _renamed(item, named)
            for item in attachments
            if isinstance(item, dict) and item.get("attachment_id") in delivered
        ]
        if kept:
            message["attachments"] = kept
        else:
            message.pop("attachments", None)
            # 附件全丢了又没有正文，就明说，别让对面等一个不会来的回复。
            if not str(message.get("text") or "").strip():
                message["type"] = "unsupported"
                message["text"] = "[对方发来的附件没能取到，无法读取其内容]"
    wire["message"] = message
    return wire


def _trace_fetch_failure(ref: AttachmentRef, error: Exception) -> None:
    """stderr 留一行诊断。stdout 是帧流，写进去会让宿主丢帧。

    ``ProviderPayloadError`` 的消息就是我们自己定的错误码，可以记；其它异常只记类型——它们的消息
    可能回显请求 URL。缺包是例外：模块名不含敏感信息，而它正是排查时最想看到的那个字。
    """
    if isinstance(error, ProviderPayloadError):
        detail = str(error)
    elif isinstance(error, ModuleNotFoundError):
        detail = f"ModuleNotFoundError:{error.name}"
    else:
        detail = type(error).__name__
    print(
        f"[connector] attachment fetch failed: id={ref.attachment_id} error={detail}",
        file=sys.stderr,
        flush=True,
    )


def _renamed(item: dict[str, object], named: dict[str, str] | None) -> dict[str, object]:
    name = (named or {}).get(str(item.get("attachment_id")))
    return item | {"name": name} if name else item
