"""WeCom (企业微信) AI bot adapter over the API-mode long connection.

Transport only: it turns callbacks into ``ChannelInboundEvent`` and Host deliveries into frames.
Admission, pairing, remote commands and auditing all stay in the Host's channel layer — a WeCom
message is forwarded no matter who sent it, exactly like every other provider.

Two ways out, both over the same socket (``wecom_session``):

* ``aibot_respond_msg`` with the inbound callback's ``req_id`` — a reply bound to that message,
  valid for 24 hours. Text goes as a ``stream`` message, which is what lets a reply grow in place:
  the same ``stream.id`` is refreshed until a frame with ``finish=true`` closes it.
* ``aibot_send_msg`` to a ``chatid`` (a group's chat id, or the person's userid for a 1:1) — used
  when there is no live ``req_id`` (task pushes, replies after the window). It cannot be edited.

Both share one budget per conversation (30 / minute). In-progress stream frames are skipped
when the budget runs low; the final frame and ordinary sends are never silently dropped.
"""

import json
import re
import time
import uuid
from collections import OrderedDict
from typing import cast

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import wecom_markdown, wecom_media
from connector_app.providers.base import AttachmentRef, OutboundAttachment, ProviderAdapter, ProviderPayloadError
from connector_app.providers.wecom_constants import (
    CHAT_TYPE_GROUP,
    CMD_RESPOND,
    CMD_SEND,
    ERR_DOWNLOAD_FAILED,
    ERR_EDIT_UNSUPPORTED,
    ERR_EVENT_TOO_LARGE,
    ERR_PAYLOAD_INVALID,
    ERR_PROVIDER,
    ERR_RATE_LIMITED,
    ERR_TRANSPORT_FAILED,
    ERR_UPLOAD_FAILED,
    GROUP_MENTION_PATTERN,
    MAX_OPEN_STREAMS,
    MAX_PROVIDER_PAYLOAD_BYTES,
    MESSAGE_PARTIAL_KEY,
    PEER_TYPE_DM,
    PEER_TYPE_GROUP,
    PROVIDER_SLUG,
    RATE_LIMIT_ERRCODES,
    REPLY_WINDOW_S,
    UNSUPPORTED_NOTE,
)
from connector_app.providers.wecom_rate import PeerRateLimiter
from connector_app.providers.wecom_session import WecomNotConnected, WecomRequestError, WecomSession
from connector_app.transport import ConnectorTransport

_MENTION = re.compile(GROUP_MENTION_PATTERN)
_MS_PER_S = 1000


class WecomAdapter(ProviderAdapter):
    capabilities = frozenset({"text", "markdown", "image", "file"})

    def __init__(
        self,
        transport: ConnectorTransport,
        session: WecomSession,
        *,
        rate: PeerRateLimiter | None = None,
    ) -> None:
        self._transport = transport
        self._session = session
        self._rate = rate or PeerRateLimiter()
        #: stream id → callback req_id, for streams not yet finished.
        self._open_streams: OrderedDict[str, str] = OrderedDict()

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        """``payload`` is the full callback frame (``cmd`` / ``headers`` / ``body``)."""
        if len(json.dumps(payload, ensure_ascii=False).encode()) > MAX_PROVIDER_PAYLOAD_BYTES:
            raise ProviderPayloadError(ERR_EVENT_TOO_LARGE)
        headers = payload.get("headers")
        req_id = headers.get("req_id") if isinstance(headers, dict) else None
        body = payload.get("body")
        if not isinstance(body, dict) or not isinstance(req_id, str) or not req_id:
            raise ProviderPayloadError(ERR_PAYLOAD_INVALID)
        message_id = body.get("msgid")
        sender = body.get("from")
        user_id = sender.get("userid") if isinstance(sender, dict) else None
        if not isinstance(message_id, str) or not message_id or not isinstance(user_id, str) or not user_id:
            raise ProviderPayloadError(ERR_PAYLOAD_INVALID)
        is_group = body.get("chattype") == CHAT_TYPE_GROUP
        chat_id = body.get("chatid")
        if is_group and not (isinstance(chat_id, str) and chat_id):
            raise ProviderPayloadError(ERR_PAYLOAD_INVALID)
        received_at = int(time.time() * _MS_PER_S)
        message = _message_body(body, message_id, is_group=is_group)
        return {
            "schema_version": 1,
            "event_id": f"{PROVIDER_SLUG}:{message_id}",
            "provider": cast(ChannelProvider, PROVIDER_SLUG),
            "account_id": account_id,
            # A 1:1 chat has no chat id; the person's userid is also what aibot_send_msg takes.
            "peer": {
                "type": PEER_TYPE_GROUP if is_group else PEER_TYPE_DM,
                "id": cast(str, chat_id) if is_group else user_id,
            },
            "sender": {"id": user_id},
            "message": message,
            "reply_target": {
                "message_id": message_id,
                "req_id": req_id,
                "reply_deadline_ms": received_at + int(REPLY_WINDOW_S * _MS_PER_S),
            },
            "received_at": received_at,
        }

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        message = event["message"]
        refs = message.get("refs") if isinstance(message, dict) else None
        return list(refs) if isinstance(refs, list) else []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        url = ref.handle.get("url", "")
        aeskey = ref.handle.get("aeskey", "")
        if not url or not aeskey:
            raise ProviderPayloadError(ERR_DOWNLOAD_FAILED)
        # The URL is pre-signed and expires in minutes; it is never logged.
        response = await self._transport.download(endpoint=url, headers={})
        if not (200 <= response.status < 300) or not response.data:
            raise ProviderPayloadError(ERR_DOWNLOAD_FAILED)
        return wecom_media.decrypt(response.data, aeskey)

    def describe_attachment(self, ref: AttachmentRef, data: bytes) -> tuple[str, str]:
        return wecom_media.describe(ref, data)

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        peer_id = _peer_id(request)
        text = request["message"].get("text")
        if not peer_id or not isinstance(text, str) or not text.strip():
            return _failed(request, ERR_PAYLOAD_INVALID)
        req_id = _live_req_id(request)
        partial = bool(request["message"].get(MESSAGE_PARTIAL_KEY))
        if req_id is None:
            if partial:
                # A push cannot be refreshed; sending the fragment would leave a stray half reply
                # next to the full one the Host falls back to.
                return _failed(request, ERR_EDIT_UNSUPPORTED)
            return await self._push(request, peer_id, wecom_markdown.render(text))
        stream_id = uuid.uuid4().hex
        ack = await self._stream(request, peer_id, req_id, stream_id, text, partial=partial)
        if partial or ack["error_code"] != ERR_PROVIDER:
            return ack
        # WeCom refused the reply binding (the req_id was spent or is unknown to it); a push
        # to the same conversation still gets the words there.
        return await self._push(request, peer_id, wecom_markdown.render(text))

    async def edit(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        stream_id = request["message"].get("target_message_id")
        req_id = self._open_streams.get(stream_id) if isinstance(stream_id, str) else None
        peer_id = _peer_id(request)
        text = request["message"].get("text")
        if req_id is None or not peer_id or not isinstance(text, str):
            # Not a stream this process opened (or it already finished): only new messages then.
            raise ProviderPayloadError(ERR_EDIT_UNSUPPORTED)
        partial = bool(request["message"].get(MESSAGE_PARTIAL_KEY))
        return await self._stream(request, peer_id, req_id, cast(str, stream_id), text, partial=partial)

    async def send_attachment(
        self, request: ChannelOutboundRequest, attachment: OutboundAttachment
    ) -> ChannelOutboundAck:
        peer_id = _peer_id(request)
        if not peer_id:
            return _failed(request, ERR_PAYLOAD_INVALID)
        if not self._rate.try_acquire(peer_id):
            return _failed(request, ERR_RATE_LIMITED, retryable=True)
        try:
            media_id = await wecom_media.upload(self._session, attachment)
        except (ProviderPayloadError, WecomRequestError, WecomNotConnected, TimeoutError):
            self._rate.release(peer_id)
            return _failed(request, ERR_UPLOAD_FAILED)
        body = wecom_media.message_for(attachment, media_id)
        req_id = _live_req_id(request)
        if req_id is not None:
            return await self._call(request, peer_id, CMD_RESPOND, body, req_id=req_id, counted=True)
        return await self._call(request, peer_id, CMD_SEND, {"chatid": peer_id, **body}, counted=True)

    async def _stream(
        self,
        request: ChannelOutboundRequest,
        peer_id: str,
        req_id: str,
        stream_id: str,
        text: str,
        *,
        partial: bool,
    ) -> ChannelOutboundAck:
        rendered = wecom_markdown.render(text)
        if partial:
            self._remember(stream_id, req_id)
            if not self._rate.try_acquire(peer_id, partial=True):
                # Skipping a refresh costs nothing: the next one carries this text and more.
                return _delivered(request, stream_id)
            frame = _stream_body(stream_id, wecom_markdown.head(rendered), finish=False)
            return await self._call(
                request, peer_id, CMD_RESPOND, frame, req_id=req_id, message_id=stream_id, counted=True
            )
        self._open_streams.pop(stream_id, None)
        first, *rest = wecom_markdown.split(rendered)
        frame = _stream_body(stream_id, first, finish=True)
        ack = await self._call(request, peer_id, CMD_RESPOND, frame, req_id=req_id, message_id=stream_id, limit=True)
        if ack["status"] != ChannelDeliveryStatus.DELIVERED or not rest:
            return ack
        # A stream message holds 20 KB; the overflow follows as ordinary pushes.
        for piece in rest:
            overflow = await self._call(request, peer_id, CMD_SEND, _markdown_body(peer_id, piece), limit=True)
            if overflow["status"] != ChannelDeliveryStatus.DELIVERED:
                return overflow
        return ack

    async def _push(self, request: ChannelOutboundRequest, peer_id: str, rendered: str) -> ChannelOutboundAck:
        ack = _failed(request, ERR_PAYLOAD_INVALID)
        for piece in wecom_markdown.split(rendered):
            ack = await self._call(request, peer_id, CMD_SEND, _markdown_body(peer_id, piece), limit=True)
            if ack["status"] != ChannelDeliveryStatus.DELIVERED:
                return ack
        return ack

    async def _call(
        self,
        request: ChannelOutboundRequest,
        peer_id: str,
        cmd: str,
        body: dict[str, object],
        *,
        req_id: str | None = None,
        message_id: str | None = None,
        limit: bool = False,
        counted: bool = False,
    ) -> ChannelOutboundAck:
        """One frame. ``limit`` takes a budget slot here; ``counted`` says the caller already did."""
        if limit and not self._rate.try_acquire(peer_id):
            return _failed(request, ERR_RATE_LIMITED, retryable=True)
        try:
            await self._session.request(cmd, body, req_id=req_id)
        except WecomRequestError as error:
            if error.errcode in RATE_LIMIT_ERRCODES:
                return _failed(request, ERR_RATE_LIMITED, retryable=True)
            return _failed(request, ERR_PROVIDER)
        except (WecomNotConnected, TimeoutError, ConnectionError, OSError):
            if limit or counted:
                self._rate.release(peer_id)
            return _failed(request, ERR_TRANSPORT_FAILED, retryable=True)
        return _delivered(request, message_id)

    def _remember(self, stream_id: str, req_id: str) -> None:
        self._open_streams[stream_id] = req_id
        self._open_streams.move_to_end(stream_id)
        while len(self._open_streams) > MAX_OPEN_STREAMS:
            self._open_streams.popitem(last=False)


def _message_body(body: dict[str, object], message_id: str, *, is_group: bool) -> dict[str, object]:
    """Text as text, pictures and files as attachments, the rest as a note the agent can answer."""
    msgtype = body.get("msgtype")
    if not isinstance(msgtype, str) or not msgtype:
        raise ProviderPayloadError(ERR_PAYLOAD_INVALID)
    if msgtype in ("text", "voice"):
        part = body.get(msgtype)
        content = part.get("content") if isinstance(part, dict) else None
        if not isinstance(content, str):
            raise ProviderPayloadError(ERR_PAYLOAD_INVALID)
        return {"type": "text", "text": _strip_mention(content, is_group)}
    words = _strip_mention(wecom_media.mixed_text(body), is_group) if msgtype == "mixed" else ""
    refs = wecom_media.refs_from_body(message_id, msgtype, body)
    if refs:
        return {
            "type": "file" if msgtype in ("file", "video") else "image",
            "text": words,
            "attachments": [
                {"attachment_id": ref.attachment_id, "name": ref.name, "mime_type": ref.mime_type} for ref in refs
            ],
            "refs": refs,
        }
    if words:
        return {"type": "text", "text": words}
    return {"type": "unsupported", "text": UNSUPPORTED_NOTE.format(msgtype=msgtype)}


def _strip_mention(text: str, is_group: bool) -> str:
    stripped = text.strip()
    # Group messages reach the bot only when they @ it; the mention is noise to the agent and
    # would hide a leading remote command such as "/stop".
    return _MENTION.sub("", stripped, count=1).strip() if is_group else stripped


def _peer_id(request: ChannelOutboundRequest) -> str:
    peer_id = request["peer"].get("id")
    return peer_id if isinstance(peer_id, str) else ""


def _live_req_id(request: ChannelOutboundRequest) -> str | None:
    target = request.get("reply_target")
    if not isinstance(target, dict):
        return None
    req_id = target.get("req_id")
    deadline = target.get("reply_deadline_ms")
    if not isinstance(req_id, str) or not req_id or not isinstance(deadline, int):
        return None
    return req_id if deadline > int(time.time() * _MS_PER_S) else None


def _stream_body(stream_id: str, content: str, *, finish: bool) -> dict[str, object]:
    return {"msgtype": "stream", "stream": {"id": stream_id, "finish": finish, "content": content}}


def _markdown_body(chat_id: str, content: str) -> dict[str, object]:
    return {"chatid": chat_id, "msgtype": "markdown", "markdown": {"content": content}}


def _delivered(request: ChannelOutboundRequest, message_id: str | None) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.DELIVERED,
        "provider_message_id": message_id,
        "retryable": False,
        "error_code": None,
        "completed_at": int(time.time() * _MS_PER_S),
    }


def _failed(request: ChannelOutboundRequest, error: str, *, retryable: bool = False) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.FAILED,
        "provider_message_id": None,
        "retryable": retryable,
        "error_code": error,
        "completed_at": int(time.time() * _MS_PER_S),
    }
