"""DingTalk adapter over Stream mode (outbound dial, no public callback URL).

Stream mode is what makes DingTalk workable for a desktop install: the connector asks
``/v1.0/gateway/connections/open`` for a one-shot wss endpoint plus ticket, dials out, and
receives callbacks over that socket. The HTTP-callback route DingTalk also offers would
need a publicly reachable URL, which a laptop does not have.

Sends try two routes, in order:

* ``sessionWebhook`` — the per-conversation URL DingTalk attaches to every inbound message.
  No access token, works for 1:1 and group alike, but it expires (~1.5h) and lives only in
  this process.
* The robot OpenAPI (``oToMessages/batchSend`` for 1:1, ``groupMessages/send`` for groups)
  once the webhook is gone: task results and late replies still need to arrive. A group is
  addressed by its ``conversationId``; a 1:1 chat needs the person's ``userId``, which only
  an inbound message carries, so it rides along in ``reply_target`` and the Host hands it
  back with every send on that route.

Attachments always take the OpenAPI route (see ``dingtalk_media``), so they reach a 1:1 chat
only while its ``reply_target`` still names the person.
"""

import json
import platform
import socket
import time

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import dingtalk_markdown, dingtalk_media
from connector_app.providers.base import AttachmentRef, OutboundAttachment, ProviderAdapter, ProviderPayloadError
from connector_app.transport import ConnectorTransport

GATEWAY_OPEN_ENDPOINT = "https://api.dingtalk.com/v1.0/gateway/connections/open"
TOKEN_ENDPOINT = "https://api.dingtalk.com/v1.0/oauth2/accessToken"
DM_SEND_ENDPOINT = "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend"
GROUP_SEND_ENDPOINT = "https://api.dingtalk.com/v1.0/robot/groupMessages/send"
#: Renew the token this long before DingTalk says it expires, so a send never races it.
TOKEN_REFRESH_MARGIN_S = 300
#: Callback topic for "a human sent the bot a message".
BOT_MESSAGE_TOPIC = "/v1.0/im/bot/messages/get"
#: System topic the gateway uses as a keepalive; it must be answered or it drops us.
PING_TOPIC = "/v1.0/gateway/connections/ping"
MAX_PROVIDER_PAYLOAD_BYTES = 256 * 1024
#: DingTalk rejects a single text message above this; agent replies routinely exceed it.
MAX_TEXT_CHARS = 4000
#: `conversationType` on inbound callbacks: "1" = 1:1 chat, "2" = group.
CONVERSATION_TYPE_DM = "1"


def _message_body(payload: dict[str, object], message_id: str, robot_code: str) -> dict[str, object]:
    """Text as text, pictures and files as attachments, the rest as a note the agent can answer.

    Dropping a message silently would leave the person waiting for a reply that never comes.
    Voice usually arrives with DingTalk's own transcript, which is used as the text; rich text
    keeps its words next to its pictures.
    """
    msgtype = payload.get("msgtype")
    text = payload.get("text")
    content = text.get("content") if isinstance(text, dict) else None
    if isinstance(content, str) and msgtype in (None, "text"):
        return {"type": "text", "text": content.strip()}
    if not isinstance(msgtype, str) or not msgtype or msgtype == "text":
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    body = payload.get("content")
    body = body if isinstance(body, dict) else {}
    if msgtype == "audio":
        spoken = body.get("recognition")
        if isinstance(spoken, str) and spoken.strip():
            return {"type": "text", "text": spoken.strip()}
    words = ""
    if msgtype == "richText":
        parts = body.get("richText")
        parts = parts if isinstance(parts, list) else []
        words = "".join(
            part["text"] for part in parts if isinstance(part, dict) and isinstance(part.get("text"), str)
        ).strip()
        if words and all(isinstance(part, dict) and "text" in part for part in parts):
            return {"type": "text", "text": words}
    refs = dingtalk_media.refs_from_payload(message_id, msgtype, body, robot_code)
    if refs:
        return {
            "type": "file" if msgtype in ("file", "video") else "image",
            "text": words,
            "attachments": [
                {"attachment_id": ref.attachment_id, "name": ref.name, "mime_type": ref.mime_type} for ref in refs
            ],
            "refs": refs,
        }
    note = f"[对方发来一条 {msgtype} 消息，当前无法读取其内容]"
    return {"type": "unsupported", "text": f"{words}\n{note}" if words else note}


def _local_ip() -> str:
    """Match the official SDK's routed local-IP hint without sending application data."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            return str(sock.getsockname()[0])
    except OSError:
        return ""


def _split_text(text: str) -> list[str]:
    """Cut ``text`` into <=MAX_TEXT_CHARS pieces, preferring a line break as the seam."""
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


class DingTalkAdapter(ProviderAdapter):
    capabilities = frozenset({"text", "markdown", "image", "file"})

    def __init__(self, transport: ConnectorTransport, client_id: str, client_secret: str) -> None:
        self._transport = transport
        # Credentials stay private: they are never rendered into frames, errors or repr.
        self._client_id = client_id
        self._client_secret = client_secret
        #: peer id → (sessionWebhook, expiry ms). The reply address is only knowable from
        #: an inbound message, so it is remembered here rather than asked for in settings.
        self._session_webhooks: dict[str, tuple[str, int]] = {}
        self._access_token = ""
        self._access_token_expires_at = 0.0
        self._oapi_access_token = ""
        self._oapi_access_token_expires_at = 0.0

    async def open_connection(self) -> tuple[str, str]:
        """Exchange the app credential for a wss endpoint and ticket.

        Both are single-use and short-lived, so this runs again on every reconnect.
        """
        response = await self._transport.request(
            method="POST",
            endpoint=GATEWAY_OPEN_ENDPOINT,
            headers={
                "accept": "application/json",
                "content-type": "application/json",
                "user-agent": (f"DingTalkStream/1.0 StablEdge Python/{platform.python_version()}"),
            },
            body={
                "clientId": self._client_id,
                "clientSecret": self._client_secret,
                "localIp": _local_ip(),
                # The Open Platform's "Event subscription" connection check sends an EVENT
                # probe. Registering only the bot CALLBACK keeps chat working but makes that
                # official check report a false failure, so mirror the SDK's full subscription.
                "subscriptions": [
                    {"type": "EVENT", "topic": "*"},
                    {"type": "CALLBACK", "topic": BOT_MESSAGE_TOPIC},
                ],
                "ua": "dingtalk-sdk-python/stabledge-connector-1.0",
            },
        )
        endpoint = response.body.get("endpoint")
        ticket = response.body.get("ticket")
        if not (200 <= response.status < 300) or not isinstance(endpoint, str) or not isinstance(ticket, str):
            provider_code = response.body.get("code")
            safe_code = provider_code if isinstance(provider_code, str) else "unknown"
            raise ProviderPayloadError(f"CHANNEL_PROVIDER_DINGTALK_ERROR status={response.status} code={safe_code}")
        return endpoint, ticket

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        if len(json.dumps(payload, ensure_ascii=False).encode()) > MAX_PROVIDER_PAYLOAD_BYTES:
            raise ProviderPayloadError("CHANNEL_EVENT_TOO_LARGE")
        message_id = payload.get("msgId")
        conversation_id = payload.get("conversationId")
        sender_id = payload.get("senderStaffId") or payload.get("senderId")
        if not isinstance(message_id, str) or not isinstance(conversation_id, str):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        if not isinstance(sender_id, str):
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        robot_code = payload.get("robotCode")
        body = _message_body(
            payload,
            message_id,
            robot_code if isinstance(robot_code, str) and robot_code else self._client_id,
        )
        webhook = payload.get("sessionWebhook")
        expires_at = payload.get("sessionWebhookExpiredTime")
        if isinstance(webhook, str) and webhook:
            self._session_webhooks[conversation_id] = (
                webhook,
                expires_at if isinstance(expires_at, int) else 0,
            )
        conversation_type = payload.get("conversationType")
        reply_target: dict[str, object] = {"message_id": message_id}
        # `senderId` is an opaque per-bot id the send APIs do not accept; only the staff id is.
        staff_id = payload.get("senderStaffId")
        if isinstance(staff_id, str) and staff_id:
            reply_target["staff_id"] = staff_id
        if isinstance(robot_code, str) and robot_code:
            reply_target["robot_code"] = robot_code
        sender: dict[str, object] = {"id": sender_id}
        nick = payload.get("senderNick")
        if isinstance(nick, str) and nick.strip():
            sender["name"] = nick.strip()[:64]
        return {
            "schema_version": 1,
            "event_id": f"dingtalk:{message_id}",
            "provider": ChannelProvider.DINGTALK,
            "account_id": account_id,
            "peer": {
                "type": "dm" if conversation_type == CONVERSATION_TYPE_DM else "group",
                "id": conversation_id,
            },
            "sender": sender,
            "message": body,
            "reply_target": reply_target,
            "received_at": int(time.time() * 1000),
        }

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        message = event["message"]
        refs = message.get("refs") if isinstance(message, dict) else None
        return list(refs) if isinstance(refs, list) else []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        code = ref.handle.get("download_code", "")
        if not code:
            raise ProviderPayloadError("CHANNEL_ATTACHMENT_INVALID")
        token = await self._token()
        if token is None:
            raise ProviderPayloadError("CHANNEL_PROVIDER_DINGTALK_AUTH")
        response = await self._transport.request(
            method="POST",
            endpoint=dingtalk_media.DOWNLOAD_ENDPOINT,
            headers={"content-type": "application/json", "x-acs-dingtalk-access-token": token},
            body={"downloadCode": code, "robotCode": ref.handle.get("robot_code") or self._client_id},
        )
        url = response.body.get("downloadUrl")
        if not (200 <= response.status < 300) or not isinstance(url, str) or not url:
            if response.status == 401:
                self._access_token = ""
            raise ProviderPayloadError("CHANNEL_PROVIDER_DINGTALK_DOWNLOAD_FAILED")
        # The URL is pre-signed; sending the token along would only leak it to the CDN.
        download = await self._transport.download(endpoint=url, headers={})
        if not (200 <= download.status < 300) or not download.data:
            raise ProviderPayloadError("CHANNEL_PROVIDER_DINGTALK_DOWNLOAD_FAILED")
        return download.data

    def describe_attachment(self, ref: AttachmentRef, data: bytes) -> tuple[str, str]:
        return dingtalk_media.describe(ref, data)

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """Send through the live ``sessionWebhook`` if there is one, else the robot OpenAPI."""
        peer_id = request["peer"].get("id")
        if not isinstance(peer_id, str) or not peer_id:
            return self._ack(request, retryable=False, error="CHANNEL_PROVIDER_PAYLOAD_INVALID")
        text = request["message"].get("text")
        chunks = _split_text(text if isinstance(text, str) else "")
        webhook = self._live_webhook(peer_id)
        if webhook is not None:
            return await self._send_by_webhook(request, webhook, chunks)
        messages: list[tuple[str, dict[str, object]]] = [
            ("sampleMarkdown", {"title": dingtalk_markdown.title(chunk), "text": dingtalk_markdown.render(chunk)})
            for chunk in chunks
        ]
        return await self._send_by_openapi(request, peer_id, messages)

    async def send_attachment(
        self, request: ChannelOutboundRequest, attachment: OutboundAttachment
    ) -> ChannelOutboundAck:
        """Upload, then send the ``media_id`` through the robot OpenAPI (never the webhook)."""
        peer_id = request["peer"].get("id")
        if not isinstance(peer_id, str) or not peer_id:
            return self._ack(request, retryable=False, error="CHANNEL_PROVIDER_PAYLOAD_INVALID")
        reply_target = request.get("reply_target")
        staff_id = reply_target.get("staff_id") if isinstance(reply_target, dict) else None
        if request["peer"].get("type") == "dm" and not (isinstance(staff_id, str) and staff_id):
            return self._ack(request, retryable=False, error="CHANNEL_PROVIDER_SESSION_EXPIRED")
        token = await self._oapi_token()
        if token is None:
            return self._ack(request, retryable=True, error="CHANNEL_PROVIDER_DINGTALK_AUTH")
        try:
            media_id = await dingtalk_media.upload(self._transport, token, attachment)
        except ProviderPayloadError as error:
            if str(error) == "CHANNEL_PROVIDER_DINGTALK_AUTH":
                self._oapi_access_token = ""
                return self._ack(request, retryable=True, error=str(error))
            return self._ack(request, retryable=False, error=str(error))
        return await self._send_by_openapi(request, peer_id, [dingtalk_media.message_for(attachment, media_id)])

    def _live_webhook(self, peer_id: str) -> str | None:
        entry = self._session_webhooks.get(peer_id)
        if entry is None:
            return None
        webhook, expires_at = entry
        if expires_at and expires_at <= int(time.time() * 1000):
            self._session_webhooks.pop(peer_id, None)
            return None
        return webhook

    async def _send_by_webhook(
        self, request: ChannelOutboundRequest, webhook: str, chunks: list[str]
    ) -> ChannelOutboundAck:
        for chunk in chunks:
            response = await self._transport.request(
                method="POST",
                endpoint=webhook,
                headers={"content-type": "application/json"},
                body={
                    "msgtype": "markdown",
                    "markdown": {"title": dingtalk_markdown.title(chunk), "text": dingtalk_markdown.render(chunk)},
                },
            )
            if not (200 <= response.status < 300) or response.body.get("errcode") not in (None, 0):
                return self._ack(
                    request, retryable=_retryable(response.status), error="CHANNEL_PROVIDER_DINGTALK_ERROR"
                )
        # sessionWebhook replies carry no message id in the response body.
        return self._delivered(request, None)

    async def _send_by_openapi(
        self,
        request: ChannelOutboundRequest,
        peer_id: str,
        messages: list[tuple[str, dict[str, object]]],
    ) -> ChannelOutboundAck:
        reply_target = request.get("reply_target")
        reply_target = reply_target if isinstance(reply_target, dict) else {}
        robot_code = reply_target.get("robot_code")
        robot_code = robot_code if isinstance(robot_code, str) and robot_code else self._client_id
        staff_id = reply_target.get("staff_id")
        is_dm = request["peer"].get("type") == "dm"
        if is_dm and not (isinstance(staff_id, str) and staff_id):
            # A 1:1 chat is addressed by the person, and only an inbound message names them.
            return self._ack(request, retryable=False, error="CHANNEL_PROVIDER_SESSION_EXPIRED")
        token = await self._token()
        if token is None:
            return self._ack(request, retryable=True, error="CHANNEL_PROVIDER_DINGTALK_AUTH")
        endpoint = DM_SEND_ENDPOINT if is_dm else GROUP_SEND_ENDPOINT
        target: dict[str, object] = {"userIds": [staff_id]} if is_dm else {"openConversationId": peer_id}
        message_id: str | None = None
        for msg_key, msg_param in messages:
            response = await self._transport.request(
                method="POST",
                endpoint=endpoint,
                headers={"content-type": "application/json", "x-acs-dingtalk-access-token": token},
                body={
                    "robotCode": robot_code,
                    "msgKey": msg_key,
                    "msgParam": json.dumps(msg_param, ensure_ascii=False),
                    **target,
                },
            )
            if response.status == 401:
                self._access_token = ""
            if not (200 <= response.status < 300):
                return self._ack(
                    request, retryable=_retryable(response.status), error="CHANNEL_PROVIDER_DINGTALK_ERROR"
                )
            # batchSend answers 200 even when the person was refused; the lists say why.
            if staff_id in _string_list(response.body.get("flowControlledStaffIdList")):
                return self._ack(request, retryable=True, error="CHANNEL_PROVIDER_DINGTALK_RATE_LIMITED")
            if staff_id in _string_list(response.body.get("invalidStaffIdList")):
                return self._ack(request, retryable=False, error="CHANNEL_PROVIDER_DINGTALK_ERROR")
            key = response.body.get("processQueryKey")
            message_id = key if isinstance(key, str) else message_id
        return self._delivered(request, message_id)

    async def _token(self) -> str | None:
        """The app access token, cached until shortly before it expires."""
        if self._access_token and time.time() < self._access_token_expires_at:
            return self._access_token
        response = await self._transport.request(
            method="POST",
            endpoint=TOKEN_ENDPOINT,
            headers={"content-type": "application/json"},
            body={"appKey": self._client_id, "appSecret": self._client_secret},
        )
        token = response.body.get("accessToken")
        if not (200 <= response.status < 300) or not isinstance(token, str) or not token:
            return None
        expire_in = response.body.get("expireIn")
        lifetime = expire_in if isinstance(expire_in, int) and expire_in > 0 else 7200
        self._access_token = token
        self._access_token_expires_at = time.time() + max(lifetime - TOKEN_REFRESH_MARGIN_S, 60)
        return token

    async def _oapi_token(self) -> str | None:
        """The legacy ``gettoken`` token that ``media/upload`` takes, cached like the v1.0 one."""
        if self._oapi_access_token and time.time() < self._oapi_access_token_expires_at:
            return self._oapi_access_token
        fetched = await dingtalk_media.legacy_token(self._transport, self._client_id, self._client_secret)
        if fetched is None:
            return None
        token, lifetime = fetched
        self._oapi_access_token = token
        self._oapi_access_token_expires_at = time.time() + max(lifetime - TOKEN_REFRESH_MARGIN_S, 60)
        return token

    def _delivered(self, request: ChannelOutboundRequest, message_id: str | None) -> ChannelOutboundAck:
        return {
            "schema_version": 1,
            "delivery_id": request["delivery_id"],
            "status": ChannelDeliveryStatus.DELIVERED,
            "provider_message_id": message_id,
            "retryable": False,
            "error_code": None,
            "completed_at": int(time.time() * 1000),
        }

    def _ack(self, request: ChannelOutboundRequest, *, retryable: bool, error: str) -> ChannelOutboundAck:
        return {
            "schema_version": 1,
            "delivery_id": request["delivery_id"],
            "status": ChannelDeliveryStatus.FAILED,
            "provider_message_id": None,
            "retryable": retryable,
            "error_code": error,
            "completed_at": int(time.time() * 1000),
        }


def _retryable(status: int) -> bool:
    return status == 429 or status >= 500


def _string_list(value: object) -> list[str]:
    return [item for item in value if isinstance(item, str)] if isinstance(value, list) else []


def decode_stream_frame(raw: str) -> tuple[str, str, dict[str, object]] | None:
    """Decode one gateway frame into ``(topic, message_id, data)``.

    Returns ``None`` for anything unparseable: the socket is shared by callbacks, system
    events and keepalives, and one malformed frame must not take the connection down.
    """
    try:
        frame = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(frame, dict):
        return None
    headers = frame.get("headers")
    headers = headers if isinstance(headers, dict) else {}
    topic = headers.get("topic")
    message_id = headers.get("messageId")
    if not isinstance(topic, str) or not isinstance(message_id, str):
        return None
    data = frame.get("data")
    if isinstance(data, str):
        try:
            data = json.loads(data)
        except json.JSONDecodeError:
            data = {}
    return topic, message_id, data if isinstance(data, dict) else {}


def stream_ack(message_id: str, data: dict[str, object] | None = None) -> str:
    """Build the ACK the gateway expects for every frame it sends.

    Unacknowledged frames are redelivered and eventually get the connection dropped, so
    keepalives are answered exactly like callbacks — with the same ``messageId``.
    """
    return json.dumps(
        {
            "code": 200,
            "headers": {"contentType": "application/json", "messageId": message_id},
            "message": "OK",
            "data": json.dumps(data or {}, ensure_ascii=False),
        },
        separators=(",", ":"),
        ensure_ascii=False,
    )
