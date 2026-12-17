"""Discord provider: transport only — normalise gateway messages, send / edit / upload via REST.

What is deliberately *not* here: admission (who may talk to the agent), remote commands
(``/stop`` and friends) and auditing. Every normalised message goes up to the Host, which
owns those for all channels. This module only answers "how does Discord carry it".

Peer model. ``peer.id`` is the Discord channel id we reply into: a DM channel, a guild
text channel, or a thread. Guild messages carry ``peer.type = group`` plus ``guild_id`` so
the Host's pending list can tell a server channel from a DM; the Host never auto-admits
Discord peers (``ConnectorProvider::allows_auto_peer_approval``), so a new server or
channel always waits for approval. A thread is its own channel id, which is how "one thread
= one remote conversation" falls out without extra state.

Guild messages are forwarded only when they @mention the bot (or reply to it): in a busy
server, everything else is other people talking to each other.
"""

import asyncio
import json
import time
from typing import cast

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import discord_text
from connector_app.providers.base import (
    CAPABILITY_FILE,
    CAPABILITY_IMAGE,
    CAPABILITY_TEXT,
    AttachmentRef,
    OutboundAttachment,
    ProviderAdapter,
    ProviderPayloadError,
)
from connector_app.providers.discord_rest import STATUS_RATE_LIMITED, STATUS_UNAUTHORIZED, DiscordRest
from connector_app.transport import TransportResponse

MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024
#: Wire slug. A plain string (``ChannelProvider`` is a StrEnum, so it compares equal) keeps
#: this module importable whether or not the generated enum already has the member.
PROVIDER_SLUG = "discord"
#: ``POST /channels/{id}/typing`` shows for about 10 s; renew a little before it lapses.
TYPING_RENEW_SECONDS = 8.0
#: Upper bound on one renewal loop, in case the Host's "stop" never arrives.
TYPING_MAX_SECONDS = 600.0
#: Separator for multi-message ids in ``provider_message_id`` (Discord ids are digits).
MESSAGE_ID_SEPARATOR = ","
#: Upload limit for bots without a boosted server; larger files are refused before upload.
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
PEER_DM = "dm"
PEER_GROUP = "group"
ERROR_SEND = "CHANNEL_PROVIDER_DISCORD_ERROR"
ERROR_UPLOAD = "CHANNEL_PROVIDER_DISCORD_UPLOAD_FAILED"
ERROR_AUTH = "CHANNEL_PROVIDER_AUTH_FAILED"
#: Do not ping anyone from an agent reply, however the text happens to be phrased.
NO_MENTIONS: dict[str, object] = {"parse": []}


class DiscordAdapter(ProviderAdapter):
    capabilities = frozenset({CAPABILITY_TEXT, CAPABILITY_IMAGE, CAPABILITY_FILE, "markdown", "typing"})

    def __init__(self, rest: DiscordRest) -> None:
        self._rest = rest
        self.bot_user_id = ""
        self._typing: dict[str, asyncio.Task[None]] = {}

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        if len(json.dumps(payload, ensure_ascii=False).encode()) > MAX_PROVIDER_PAYLOAD_BYTES:
            raise ProviderPayloadError("CHANNEL_EVENT_TOO_LARGE")
        message_id = payload.get("id")
        channel_id = payload.get("channel_id")
        author = payload.get("author")
        if not isinstance(message_id, str) or not isinstance(channel_id, str) or not isinstance(author, dict):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        author_id = author.get("id")
        if not isinstance(author_id, str):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        if author.get("bot") is True or author_id == self.bot_user_id or payload.get("webhook_id"):
            # Our own replies come back through the gateway; answering them loops forever.
            raise ProviderPayloadError("CHANNEL_PROVIDER_SELF_MESSAGE")
        if payload.get("type") not in discord_text.USER_MESSAGE_TYPES:
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        guild_id = payload.get("guild_id")
        in_guild = isinstance(guild_id, str) and bool(guild_id)
        if in_guild and not self._addressed_to_bot(payload):
            raise ProviderPayloadError("CHANNEL_PROVIDER_NOT_ADDRESSED")
        peer: dict[str, object] = {"type": PEER_GROUP if in_guild else PEER_DM, "id": channel_id}
        if in_guild:
            peer["guild_id"] = guild_id
        sender: dict[str, object] = {"id": author_id}
        name = author.get("global_name") or author.get("username")
        if isinstance(name, str) and name.strip():
            sender["name"] = name.strip()[:64]
        return {
            "schema_version": 1,
            "event_id": f"discord:{message_id}",
            "provider": cast(ChannelProvider, PROVIDER_SLUG),
            "account_id": account_id,
            "peer": peer,
            "sender": sender,
            "message": discord_text.message_body(payload, self.bot_user_id),
            "reply_target": {"message_id": message_id, "channel_id": channel_id},
            "received_at": int(time.time() * 1000),
        }

    def _addressed_to_bot(self, payload: dict[str, object]) -> bool:
        if discord_text.mentions_user(payload, self.bot_user_id):
            return True
        referenced = payload.get("referenced_message")
        author = referenced.get("author") if isinstance(referenced, dict) else None
        return isinstance(author, dict) and bool(self.bot_user_id) and author.get("id") == self.bot_user_id

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        message = event["message"]
        refs = message.get("refs") if isinstance(message, dict) else None
        return list(refs) if isinstance(refs, list) else []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        """CDN URLs are signed; no bot token goes along (it would leak to the CDN host)."""
        url = ref.handle.get("url", "")
        if not url:
            raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
        response = await self._rest.download(url)
        if not (200 <= response.status < 300) or not response.data:
            raise ProviderPayloadError("CHANNEL_PROVIDER_DISCORD_DOWNLOAD_FAILED")
        return response.data

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Send one reply, split at 2000 characters; the ack names every piece, in order."""
        channel_id = _channel(request)
        text = request["message"].get("text")
        ids: list[str] = []
        response = TransportResponse(200, {})
        for piece in discord_text.split_text(text if isinstance(text, str) else ""):
            response = await self._post(channel_id, piece)
            if not _ok(response):
                return _ack(request, response, ids)
            ids.append(str(response.body.get("id", "")))
        return _ack(request, response, ids)

    async def edit(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Rewrite a streamed reply. ``target_message_id`` may name several pieces.

        Pieces whose text did not change are skipped (each PATCH costs rate-limit budget);
        a reply that grew past the last piece gets new messages appended, and the ack
        returns the full id list so the next edit addresses all of them.
        """
        channel_id = _channel(request)
        message = request["message"]
        target = message.get("target_message_id")
        text = message.get("text")
        if not isinstance(target, str) or not target:
            return _failed(request, "CHANNEL_EDIT_TARGET_MISSING", retryable=False)
        ids = [item for item in target.split(MESSAGE_ID_SEPARATOR) if item]
        pieces = discord_text.split_text(text if isinstance(text, str) else "")
        response = TransportResponse(200, {})
        out: list[str] = []
        for index, piece in enumerate(pieces):
            if index < len(ids):
                response = await self._rest.call(
                    "PATCH",
                    f"/channels/{channel_id}/messages/{ids[index]}",
                    {"content": piece, "allowed_mentions": NO_MENTIONS},
                    bucket=channel_id,
                )
                if not _ok(response):
                    return _ack(request, response, out)
                out.append(ids[index])
            else:
                response = await self._post(channel_id, piece)
                if not _ok(response):
                    return _ack(request, response, out)
                out.append(str(response.body.get("id", "")))
        # A reply only ever grows while streaming; extra old pieces would mean it shrank.
        for stale in ids[len(pieces) :]:
            await self._rest.call("DELETE", f"/channels/{channel_id}/messages/{stale}", bucket=channel_id)
        return _ack(request, response, out)

    async def send_attachment(
        self, request: ChannelOutboundRequest, attachment: OutboundAttachment
    ) -> ChannelOutboundAck:
        if len(attachment.data) > MAX_UPLOAD_BYTES:
            return _failed(request, ERROR_UPLOAD, retryable=False)
        channel_id = _channel(request)
        caption = request["message"].get("text")
        payload: dict[str, object] = {
            "attachments": [{"id": 0, "filename": attachment.name or "attachment.bin"}],
            "allowed_mentions": NO_MENTIONS,
        }
        if isinstance(caption, str) and caption.strip():
            payload["content"] = discord_text.split_text(caption)[0]
        response = await self._rest.upload(
            f"/channels/{channel_id}/messages",
            payload=payload,
            file_name=attachment.name or "attachment.bin",
            file_bytes=attachment.data,
            file_mime=attachment.mime_type or "application/octet-stream",
            bucket=channel_id,
        )
        if _ok(response):
            return _ack(request, response, [str(response.body.get("id", ""))])
        failure = ERROR_AUTH if response.status == STATUS_UNAUTHORIZED else ERROR_UPLOAD
        return _failed(request, failure, retryable=response.status == STATUS_RATE_LIMITED or response.status >= 500)

    async def set_typing(
        self,
        user_id: str,
        *,
        active: bool,
        reply_target: dict[str, object] | None = None,
        failed: bool = False,
    ) -> None:
        _ = (reply_target, failed)
        previous = self._typing.pop(user_id, None)
        if previous is not None:
            previous.cancel()
        if active:
            self._typing[user_id] = asyncio.create_task(self._keep_typing(user_id))

    async def _keep_typing(self, channel_id: str) -> None:
        deadline = time.monotonic() + TYPING_MAX_SECONDS
        while time.monotonic() < deadline:
            try:
                await self._rest.call("POST", f"/channels/{channel_id}/typing", bucket=channel_id)
            except Exception:
                # Cosmetic: a failed renewal must never surface as a delivery failure.
                return
            await asyncio.sleep(TYPING_RENEW_SECONDS)

    async def _post(self, channel_id: str, content: str) -> TransportResponse:
        return await self._rest.call(
            "POST",
            f"/channels/{channel_id}/messages",
            {"content": content, "allowed_mentions": NO_MENTIONS},
            bucket=channel_id,
        )


def _channel(request: ChannelOutboundRequest) -> str:
    peer_id = request["peer"].get("id")
    if not isinstance(peer_id, str) or not peer_id.isdigit():
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    return peer_id


def _ok(response: TransportResponse) -> bool:
    return 200 <= response.status < 300


def _ack(request: ChannelOutboundRequest, response: TransportResponse, ids: list[str]) -> ChannelOutboundAck:
    joined = MESSAGE_ID_SEPARATOR.join(item for item in ids if item) or None
    if _ok(response):
        return {
            "schema_version": 1,
            "delivery_id": request["delivery_id"],
            "status": ChannelDeliveryStatus.DELIVERED,
            "provider_message_id": joined,
            "retryable": False,
            "error_code": None,
            "completed_at": int(time.time() * 1000),
        }
    code = ERROR_AUTH if response.status == STATUS_UNAUTHORIZED else ERROR_SEND
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.FAILED,
        "provider_message_id": joined,
        "retryable": response.status == STATUS_RATE_LIMITED or response.status >= 500,
        "error_code": code,
        "completed_at": int(time.time() * 1000),
    }


def _failed(request: ChannelOutboundRequest, code: str, *, retryable: bool) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.FAILED,
        "provider_message_id": None,
        "retryable": retryable,
        "error_code": code,
        "completed_at": int(time.time() * 1000),
    }
