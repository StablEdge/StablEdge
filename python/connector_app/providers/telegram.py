import asyncio
import json
import time

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers.base import ProviderAdapter, ProviderPayloadError
from connector_app.transport import ConnectorTransport

MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024
LONG_POLL_TIMEOUT_SECONDS = 25
# Telegram rejects sendMessage above 4096 characters. Agent replies routinely exceed
# that, and a rejected send means the human sees nothing at all — so split instead.
MAX_TEXT_CHARS = 4096
#: ``sendChatAction`` shows for about 5 s, so a long turn has to keep renewing it.
TYPING_RENEW_SECONDS = 4.0
#: Upper bound on one renewal loop, in case the Host's "stop" never arrives.
TYPING_MAX_SECONDS = 600.0
#: Message fields that mean "a person sent us content we cannot read yet". Order matters:
#: an animation also carries ``document``. Anything else without ``text`` is a service
#: message (someone joined, a message was pinned) and is dropped — answering those would
#: run the agent on every group event.
CONTENT_KINDS = (
    "photo",
    "animation",
    "video",
    "video_note",
    "voice",
    "audio",
    "document",
    "sticker",
    "location",
    "venue",
    "contact",
    "poll",
    "dice",
)


def _message_body(message: dict[str, object]) -> dict[str, object]:
    """Text as text; content we cannot read becomes a note the agent can answer.

    Dropping it silently would leave the person waiting for a reply that never comes. The
    caption is kept: "what is this?" under a photo is the most common way to ask.
    """
    text = message.get("text")
    if isinstance(text, str):
        return {"type": "text", "text": text}
    kind = next((key for key in CONTENT_KINDS if key in message), None)
    if kind is None:
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    note = f"[对方发来一条 {kind} 消息，当前无法读取其内容]"
    caption = message.get("caption")
    caption = caption.strip() if isinstance(caption, str) else ""
    return {"type": "unsupported", "text": f"{caption}\n{note}" if caption else note}


def _split_text(text: str) -> list[str]:
    """Cut ``text`` into <=MAX_TEXT_CHARS pieces, preferring a line break as the seam.

    Empty input still yields one chunk: Telegram rejects empty text, and letting the
    request fail keeps that visible in the ACK rather than silently sending nothing.
    """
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


class TelegramAdapter(ProviderAdapter):
    capabilities = frozenset({"text", "markdown", "typing"})

    def __init__(self, transport: ConnectorTransport, api_endpoint: str) -> None:
        # Endpoint may contain the bot token. It is kept private and never rendered in errors/logs.
        self._transport = transport
        self._api_endpoint = api_endpoint
        self._typing: dict[str, asyncio.Task[None]] = {}

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        if len(json.dumps(payload, ensure_ascii=False).encode()) > MAX_PROVIDER_PAYLOAD_BYTES:
            raise ProviderPayloadError("CHANNEL_EVENT_TOO_LARGE")
        update_id = payload.get("update_id")
        message = payload.get("message")
        if not isinstance(update_id, int) or not isinstance(message, dict):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        chat = message.get("chat")
        sender = message.get("from")
        if not isinstance(chat, dict) or not isinstance(sender, dict):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        body = _message_body(message)
        chat_id = chat.get("id")
        sender_id = sender.get("id")
        if not isinstance(chat_id, int | str) or not isinstance(sender_id, int | str):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        sender_out: dict[str, object] = {"id": str(sender_id)}
        name = sender.get("username") or sender.get("first_name")
        if isinstance(name, str) and name.strip():
            sender_out["name"] = name.strip()[:64]
        return {
            "schema_version": 1,
            "event_id": f"telegram:{update_id}",
            "provider": ChannelProvider.TELEGRAM,
            "account_id": account_id,
            "peer": {"type": "dm" if chat.get("type") == "private" else "group", "id": str(chat_id)},
            "sender": sender_out,
            "message": body,
            "reply_target": {"message_id": message.get("message_id")},
            "received_at": int(time.time() * 1000),
        }

    async def fetch_updates(self, offset: int) -> tuple[list[dict[str, object]], int]:
        """Long-poll one batch of updates and return them with the next offset.

        Long polling (not a webhook) is what makes a desktop install workable: the
        connector dials out, so it needs no public callback URL, no tunnel and no
        inbound firewall hole. ``offset`` is Telegram's own acknowledgement cursor —
        returning ``update_id + 1`` is what stops the same update coming back.
        """
        response = await self._transport.request(
            method="POST",
            endpoint=f"{self._api_endpoint}/getUpdates",
            headers={"content-type": "application/json"},
            body={
                "offset": offset,
                "timeout": LONG_POLL_TIMEOUT_SECONDS,
                "allowed_updates": ["message"],
            },
        )
        if not (200 <= response.status < 300 and response.body.get("ok") is True):
            raise ProviderPayloadError("CHANNEL_PROVIDER_TELEGRAM_ERROR")
        result = response.body.get("result")
        updates = [item for item in result if isinstance(item, dict)] if isinstance(result, list) else []
        next_offset = offset
        for update in updates:
            update_id = update.get("update_id")
            if isinstance(update_id, int):
                next_offset = max(next_offset, update_id + 1)
        return updates, next_offset

    async def set_typing(
        self,
        user_id: str,
        *,
        active: bool,
        reply_target: dict[str, object] | None = None,
        failed: bool = False,
    ) -> None:
        """Start or stop renewing "typing…" in this chat; returns without waiting on Telegram."""
        _ = (reply_target, failed)
        previous = self._typing.pop(user_id, None)
        if previous is not None:
            previous.cancel()
        if active:
            self._typing[user_id] = asyncio.create_task(self._keep_typing(user_id))

    async def _keep_typing(self, chat_id: str) -> None:
        deadline = time.monotonic() + TYPING_MAX_SECONDS
        while time.monotonic() < deadline:
            try:
                await self._transport.request(
                    method="POST",
                    endpoint=f"{self._api_endpoint}/sendChatAction",
                    headers={"content-type": "application/json"},
                    body={"chat_id": chat_id, "action": "typing"},
                )
            except Exception:
                # Cosmetic: a failed renewal must not surface anywhere, least of all as a
                # task exception logged next to real delivery failures.
                return
            await asyncio.sleep(TYPING_RENEW_SECONDS)

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Send one reply, chunked to Telegram's per-message limit.

        The ACK describes the delivery as a whole: it reports the first chunk's message
        id (that is the one the human sees as "the reply") and fails as soon as any
        chunk fails, so the host never records a partially delivered reply as done.
        """
        peer_id = request["peer"].get("id")
        text = request["message"].get("text")
        chunks = _split_text(text if isinstance(text, str) else "")
        status = 200
        provider_id: object = None
        for index, chunk in enumerate(chunks):
            response = await self._transport.request(
                method="POST",
                endpoint=f"{self._api_endpoint}/sendMessage",
                headers={"content-type": "application/json"},
                body={"chat_id": peer_id, "text": chunk},
            )
            status = response.status
            if not (200 <= response.status < 300 and response.body.get("ok") is True):
                break
            result = response.body.get("result")
            if index == 0 and isinstance(result, dict):
                provider_id = result.get("message_id")
        else:
            return {
                "schema_version": 1,
                "delivery_id": request["delivery_id"],
                "status": ChannelDeliveryStatus.DELIVERED,
                "provider_message_id": str(provider_id) if provider_id is not None else None,
                "retryable": False,
                "error_code": None,
                "completed_at": int(time.time() * 1000),
            }
        return {
            "schema_version": 1,
            "delivery_id": request["delivery_id"],
            "status": ChannelDeliveryStatus.FAILED,
            "provider_message_id": str(provider_id) if provider_id is not None else None,
            "retryable": status == 429 or status >= 500,
            "error_code": "CHANNEL_PROVIDER_TELEGRAM_ERROR",
            "completed_at": int(time.time() * 1000),
        }
