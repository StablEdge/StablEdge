"""QQ Bot adapter (official QQ 机器人 OpenAPI v2, WebSocket gateway; no public callback URL).

Transport only: receive and normalise messages, send replies and media, and respect QQ's
passive-reply window (see ``qq_window``). Who may talk to the bot, remote commands, and
auditing are the Host's job; nothing here filters or interprets what people say.

Every send is a *passive reply* when the Host hands back the inbound ``message_id`` in
``reply_target`` — the only kind QQ reliably delivers. Without one the send goes out as an
active message, which QQ throttles hard and users can switch off; its refusal is reported as
an ordinary failed ack.

Streaming is not offered: group messages do not support it, and C2C's ``stream_messages``
appends fragments rather than rewriting one message, which is not what the Host's edit-based
streaming does. Each edit would also burn one of only 4–5 passive replies.
"""

import base64
import time

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import qq_message
from connector_app.providers.base import (
    CAPABILITY_FILE,
    CAPABILITY_IMAGE,
    CAPABILITY_TEXT,
    AttachmentRef,
    OutboundAttachment,
    ProviderAdapter,
    ProviderPayloadError,
)
from connector_app.providers.qq_api import (
    ERROR_API,
    ERROR_AUTH,
    ERROR_DOWNLOAD_FAILED,
    ERROR_MEDIA_TOO_LARGE,
    ERROR_UPLOAD_FAILED,
    QQApi,
    QQAuthError,
    QQToken,
    business_ok,
    is_retryable,
)
from connector_app.providers.qq_window import PEER_C2C, PEER_CHANNEL, PEER_GROUP, ReplyBudget
from connector_app.transport import ConnectorTransport, TransportResponse

#: Conservative per-message text cap; QQ does not publish one for plain text.
MAX_TEXT_CHARS = 2000
TRUNCATION_MARK = "\n…"
#: ``file_data`` (base64 in the JSON body) is documented up to 5 MB; larger needs chunked upload.
MAX_MEDIA_BYTES = 5 * 1024 * 1024
MSG_TYPE_TEXT = 0
MSG_TYPE_MEDIA = 7
FILE_TYPE_IMAGE = 1
FILE_TYPE_FILE = 4
#: What ``file_type=1`` accepts; any other picture goes up as a plain file.
IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/jpg"})
#: Generic base-adapter code: the Host maps it to "this channel cannot carry that file".
ERROR_ATTACHMENT_UNSUPPORTED = "CHANNEL_ATTACHMENT_UNSUPPORTED"
ERROR_PAYLOAD_INVALID = "CHANNEL_PROVIDER_PAYLOAD_INVALID"

V2_TARGETS = {PEER_C2C: "/v2/users/{id}", PEER_GROUP: "/v2/groups/{id}"}
CHANNEL_MESSAGES = "/channels/{id}/messages"


def _split_text(text: str) -> list[str]:
    if len(text) <= MAX_TEXT_CHARS:
        return [text]
    chunks: list[str] = []
    rest = text
    while len(rest) > MAX_TEXT_CHARS:
        window = rest[:MAX_TEXT_CHARS]
        seam = window.rfind("\n")
        cut = seam + 1 if seam > 0 else MAX_TEXT_CHARS
        chunks.append(rest[:cut])
        rest = rest[cut:]
    if rest:
        chunks.append(rest)
    return chunks


def fit_to_budget(chunks: list[str], remaining: int | None) -> list[str]:
    """Merge the tail into the last allowed reply instead of overrunning the reply count.

    Overrunning means the platform refuses the extra pieces and the reader gets half an
    answer with no sign that more existed; a visible truncation mark is the honest version.
    """
    if remaining is None or len(chunks) <= remaining:
        return chunks
    kept = chunks[: max(remaining, 1)]
    last = kept[-1]
    room = MAX_TEXT_CHARS - len(TRUNCATION_MARK)
    kept[-1] = f"{last[:room]}{TRUNCATION_MARK}"
    return kept


class QQAdapter(ProviderAdapter):
    capabilities = frozenset({CAPABILITY_TEXT, CAPABILITY_IMAGE, CAPABILITY_FILE})

    def __init__(self, transport: ConnectorTransport, app_id: str, app_secret: str, api: QQApi | None = None) -> None:
        self._transport = transport
        self.api = api or QQApi(transport, QQToken(transport, app_id, app_secret))
        self._budget = ReplyBudget()

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        return qq_message.normalize(payload, account_id=account_id)

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        refs = event["message"].get("refs")
        return list(refs) if isinstance(refs, list) else []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        url = ref.handle.get("url", "")
        if not url:
            raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
        # A CDN URL: the bot token must not travel to it.
        download = await self._transport.download(endpoint=url, headers={})
        if not (200 <= download.status < 300) or not download.data:
            raise ProviderPayloadError(ERROR_DOWNLOAD_FAILED)
        return download.data

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        try:
            kind, raw = qq_message.split_peer(request["peer"].get("id"))
        except ProviderPayloadError:
            return _failed(request, ERROR_PAYLOAD_INVALID, retryable=False)
        text = request["message"].get("text")
        text = text if isinstance(text, str) else ""
        if not text.strip():
            return _failed(request, ERROR_PAYLOAD_INVALID, retryable=False)
        reply_to, received_at = _reply_target(request)
        blocked = self._blocked(kind, reply_to, received_at)
        if blocked:
            return _failed(request, blocked, retryable=False)
        remaining = self._budget.remaining(kind, reply_to) if reply_to else None
        message_id: str | None = None
        for chunk in fit_to_budget(_split_text(text), remaining):
            outcome = await self._post(request, kind, raw, reply_to, {"content": chunk, "msg_type": MSG_TYPE_TEXT})
            if isinstance(outcome, dict):
                return outcome
            message_id = outcome or message_id
        return _delivered(request, message_id)

    async def send_attachment(
        self, request: ChannelOutboundRequest, attachment: OutboundAttachment
    ) -> ChannelOutboundAck:
        try:
            kind, raw = qq_message.split_peer(request["peer"].get("id"))
        except ProviderPayloadError:
            return _failed(request, ERROR_PAYLOAD_INVALID, retryable=False)
        if len(attachment.data) > MAX_MEDIA_BYTES:
            return _failed(request, ERROR_MEDIA_TOO_LARGE, retryable=False)
        is_image = attachment.mime_type.lower() in IMAGE_MIMES
        if kind == PEER_CHANNEL and not is_image:
            # Guild channels only take pictures; the Host turns this into a text note instead.
            return _failed(request, ERROR_ATTACHMENT_UNSUPPORTED, retryable=False)
        reply_to, received_at = _reply_target(request)
        blocked = self._blocked(kind, reply_to, received_at)
        if blocked:
            return _failed(request, blocked, retryable=False)
        try:
            if kind == PEER_CHANNEL:
                return await self._send_channel_image(request, raw, reply_to, attachment)
            file_info = await self._upload(kind, raw, attachment, is_image)
        except QQAuthError:
            return _failed(request, ERROR_AUTH, retryable=False)
        if file_info is None:
            return _failed(request, ERROR_UPLOAD_FAILED, retryable=False)
        body: dict[str, object] = {"content": " ", "msg_type": MSG_TYPE_MEDIA, "media": {"file_info": file_info}}
        outcome = await self._post(request, kind, raw, reply_to, body)
        return outcome if isinstance(outcome, dict) else _delivered(request, outcome)

    def _blocked(self, kind: str, reply_to: str, received_at: int) -> str | None:
        if not reply_to:
            return None
        return self._budget.check(kind, reply_to, received_at, int(time.time() * 1000))

    async def _upload(self, kind: str, raw: str, attachment: OutboundAttachment, is_image: bool) -> str | None:
        response = await self.api.call(
            "POST",
            f"{V2_TARGETS[kind].format(id=raw)}/files",
            {
                "file_type": FILE_TYPE_IMAGE if is_image else FILE_TYPE_FILE,
                "file_data": base64.b64encode(attachment.data).decode("ascii"),
                "srv_send_msg": False,
                "file_name": attachment.name,
            },
        )
        file_info = response.body.get("file_info")
        return file_info if business_ok(response) and isinstance(file_info, str) and file_info else None

    async def _send_channel_image(
        self, request: ChannelOutboundRequest, raw: str, reply_to: str, attachment: OutboundAttachment
    ) -> ChannelOutboundAck:
        fields = {"msg_id": reply_to} if reply_to else {}
        response = await self.api.upload_image(
            CHANNEL_MESSAGES.format(id=raw), fields, attachment.name, attachment.data, attachment.mime_type
        )
        if not business_ok(response):
            return _failed(request, ERROR_UPLOAD_FAILED, retryable=is_retryable(response.status))
        if reply_to:
            self._budget.consume(reply_to)
        return _delivered(request, _message_id(response))

    async def _post(
        self, request: ChannelOutboundRequest, kind: str, raw: str, reply_to: str, body: dict[str, object]
    ) -> ChannelOutboundAck | str | None:
        """One message; returns its provider id, or the failed ack to hand back."""
        payload = dict(body)
        if kind == PEER_CHANNEL:
            path = CHANNEL_MESSAGES.format(id=raw)
            payload.pop("msg_type", None)
            if reply_to:
                payload["msg_id"] = reply_to
        else:
            path = f"{V2_TARGETS[kind].format(id=raw)}/messages"
            if reply_to:
                payload["msg_id"] = reply_to
                payload["msg_seq"] = self._budget.next_seq(reply_to)
        try:
            response = await self.api.call("POST", path, payload)
        except QQAuthError:
            return _failed(request, ERROR_AUTH, retryable=False)
        if not business_ok(response):
            return _failed(request, ERROR_API, retryable=is_retryable(response.status))
        if reply_to:
            self._budget.consume(reply_to)
        return _message_id(response)


def _reply_target(request: ChannelOutboundRequest) -> tuple[str, int]:
    target = request.get("reply_target")
    target = target if isinstance(target, dict) else {}
    message_id = target.get("message_id")
    received_at = target.get("received_at")
    return (
        message_id if isinstance(message_id, str) else "",
        received_at if isinstance(received_at, int) else 0,
    )


def _message_id(response: TransportResponse) -> str | None:
    value = response.body.get("id")
    return value if isinstance(value, str) and value else None


def _delivered(request: ChannelOutboundRequest, message_id: str | None) -> ChannelOutboundAck:
    return _ack(request, ChannelDeliveryStatus.DELIVERED, message_id, retryable=False, error=None)


def _failed(request: ChannelOutboundRequest, error: str, *, retryable: bool) -> ChannelOutboundAck:
    return _ack(request, ChannelDeliveryStatus.FAILED, None, retryable=retryable, error=error)


def _ack(
    request: ChannelOutboundRequest,
    status: ChannelDeliveryStatus,
    message_id: str | None,
    *,
    retryable: bool,
    error: str | None,
) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": status,
        "provider_message_id": message_id,
        "retryable": retryable,
        "error_code": error,
        "completed_at": int(time.time() * 1000),
    }
