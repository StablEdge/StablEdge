import time
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from connector_app.generated_ack import ChannelOutboundAck
from connector_app.generated_backfill_request import ChannelBackfillRequest
from connector_app.generated_backfill_result import ChannelBackfillResult, ChannelBackfillStatus
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.generated_outbound import ChannelOutboundRequest

#: 上送一条已规范化的入站事件（含附件下载）；补拉靠它把历史消息按普通 inbound 帧送出去。
EmitEvent = Callable[[ChannelInboundEvent], Awaitable[None]]
#: 这个 provider 没有历史补拉。宿主对任何 provider 都按失败关闭处理：不推进游标。
BACKFILL_UNSUPPORTED = "CHANNEL_BACKFILL_UNSUPPORTED"


class ProviderPayloadError(ValueError):
    pass


def backfill_failed(request: ChannelBackfillRequest, error_code: str, *, retryable: bool) -> ChannelBackfillResult:
    """一条没拉到任何东西的失败结果。"""
    return {
        "schema_version": 1,
        "request_id": request["request_id"],
        "account_id": request["account_id"],
        "peer_id": request["peer_id"],
        "status": ChannelBackfillStatus.FAILED,
        "fetched_count": 0,
        "error_code": error_code,
        "retryable": retryable,
        "completed_at": int(time.time() * 1000),
    }


#: Capability tokens an adapter may declare. ``text`` is the floor; the other two say whether
#: this provider can carry bytes **out**. Inbound is not a capability: whether a provider can
#: hand us an image is decided by whether ``normalize`` produced attachment refs.
CAPABILITY_TEXT = "text"
CAPABILITY_IMAGE = "image"
CAPABILITY_FILE = "file"


@dataclass(frozen=True)
class AttachmentRef:
    """One provider-side resource an inbound message points at.

    ``normalize`` is synchronous (it runs on the frame path and must not block), so it cannot
    download anything. It therefore only *names* the resource; the fetch happens afterwards
    on the event loop, and only then do the bytes cross to the Host as chunk frames.
    """

    #: Our id for this attachment; the inbound event and the chunk frames agree on it.
    attachment_id: str
    #: Provider-side handle (Feishu: message id + file key; Telegram: file id).
    handle: dict[str, str]
    name: str = ""
    mime_type: str = ""


@dataclass
class OutboundAttachment:
    """Bytes the Host wants delivered, already reassembled from ``attach`` control frames."""

    attachment_id: str
    name: str
    mime_type: str
    data: bytes = field(repr=False, default=b"")


class ProviderAdapter(ABC):
    capabilities: frozenset[str] = frozenset()

    @abstractmethod
    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        raise NotImplementedError

    @abstractmethod
    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        raise NotImplementedError

    async def set_typing(
        self,
        user_id: str,
        *,
        active: bool,
        reply_target: dict[str, object] | None = None,
        failed: bool = False,
    ) -> None:
        """Show / hide "the bot is working" on the other side.

        ``reply_target`` is the inbound message being answered, for providers whose only
        visible signal is a mark on that message; ``failed`` says how the turn ended when
        ``active`` is false.

        A no-op by default. The Host only asks providers that can render it, but the default
        still matters: a silent no-op is the right answer for any provider that later gets
        asked, whereas raising would turn a cosmetic signal into a failed delivery.
        """
        _ = (user_id, active, reply_target, failed)

    async def edit(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Replace the text of a message this bot sent earlier (streamed replies).

        The Host only streams to providers that support it, so reaching this default means
        the two sides disagree; failing the delivery makes the Host fall back to a new message.
        """
        _ = request
        raise ProviderPayloadError("CHANNEL_EDIT_UNSUPPORTED")

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        """Resources this normalised event points at; empty for a plain text message."""
        return []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        """Download one resource. Raises :class:`ProviderPayloadError` when it cannot."""
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_UNSUPPORTED")

    def describe_attachment(self, ref: AttachmentRef, data: bytes) -> tuple[str, str]:
        """Final ``(name, mime_type)`` once the bytes are in hand.

        Defaults to whatever ``normalize`` already knew, which is the right answer for every
        provider that names its files. WeChat overrides it: its image messages carry no
        filename at all, and the Host decides by extension whether an attachment is worth
        showing a vision model — so guessing ``.jpg`` for a PNG is not a cosmetic error, it
        is the model never seeing the image.
        """
        _ = data
        return ref.name, ref.mime_type

    async def backfill(self, request: ChannelBackfillRequest, emit: EmitEvent) -> ChannelBackfillResult:
        """补拉一个会话自 ``since_ms`` 起的历史消息；默认不支持，明确回失败而不是静默。"""
        _ = emit
        return backfill_failed(request, BACKFILL_UNSUPPORTED, retryable=False)

    async def send_attachment(
        self,
        request: ChannelOutboundRequest,
        attachment: OutboundAttachment,
    ) -> ChannelOutboundAck:
        """Upload and send one attachment as its own message.

        A separate message on purpose: no provider we support lets a text body and a file
        share one message (Feishu's ``msg_type`` is exclusive), so pretending otherwise would
        only push the split further down.
        """
        raise ProviderPayloadError("CHANNEL_ATTACHMENT_UNSUPPORTED")
