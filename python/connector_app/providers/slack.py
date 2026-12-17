"""Slack provider: Socket Mode inbound, Web API outbound.

Transport only. Who may talk to the bot, which conversations are allowed, what a remote
command means — all of that is the Host's channel layer. This adapter turns Slack events
into ``channel-v1`` events and ``channel-v1`` requests into Web API calls, and nothing else.

Two tokens, one keyring slot: the app-level ``xapp-`` token opens the Socket Mode
connection, the bot ``xoxb-`` token does everything else (see ``slack_api.parse_credential``).

Event mapping (generic ``channel-v1`` keys; the Host never sees Slack field names):

* ``peer``   — ``{"type": "dm"|"channel", "id": <channel id>, "thread": <thread ts>,
  "workspace": <team id>}``. ``thread`` is what makes each Slack thread its own conversation
  on the Host (``gateway.rs``). A DM's top-level messages carry no thread: one person, one
  conversation.
* ``sender`` — ``{"id": <user id>, "is_bot": bool}``. Only *our own* messages are dropped
  here; other bots go up flagged, and the Host decides (it does not run a turn for them).
* ``message`` — ``{"type", "text", "id": <ts>, "mentioned", "permalink", "attachments"}``.
"""

import time

from connector_app.generated_ack import ChannelDeliveryStatus, ChannelOutboundAck
from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.generated_outbound import ChannelOutboundRequest
from connector_app.providers import slack_api, slack_media
from connector_app.providers.base import (
    CAPABILITY_FILE,
    CAPABILITY_IMAGE,
    CAPABILITY_TEXT,
    AttachmentRef,
    OutboundAttachment,
    ProviderAdapter,
    ProviderPayloadError,
)
from connector_app.providers.slack_markdown import from_mrkdwn, to_mrkdwn
from connector_app.transport import ConnectorTransport

EVENT_APP_MENTION = "app_mention"
EVENT_MESSAGE = "message"
CHANNEL_TYPE_IM = "im"
PEER_TYPE_DM = "dm"
PEER_TYPE_CHANNEL = "channel"
#: Message subtypes that are still a person talking; everything else (edits, joins, ...) is not.
TALKING_SUBTYPES = frozenset({"", "file_share", "thread_broadcast"})
SUBTYPE_BOT = "bot_message"
#: ``chat.postMessage`` truncates beyond 40k characters; split well below it.
MAX_TEXT_CHARS = 39_000
PERMALINK_ROOT = "https://slack.com/archives"
EVENT_ID_PREFIX = "slack"

SELF_MESSAGE = "CHANNEL_PROVIDER_SELF_MESSAGE"
PAYLOAD_INVALID = "CHANNEL_PROVIDER_PAYLOAD_INVALID"
IGNORED_EVENT = "CHANNEL_PROVIDER_EVENT_IGNORED"
EDIT_TARGET_MISSING = "CHANNEL_EDIT_TARGET_MISSING"


class SlackAdapter(ProviderAdapter):
    capabilities = frozenset({CAPABILITY_TEXT, CAPABILITY_IMAGE, CAPABILITY_FILE})

    def __init__(self, transport: ConnectorTransport, *, app_token: str, bot_token: str) -> None:
        self._transport = transport
        self._app_token = app_token
        self._bot_token = bot_token
        #: Filled by :meth:`identify`; needed to drop our own echoes and spot @mentions.
        self.bot_user_id: str | None = None
        self.bot_id: str | None = None

    def __repr__(self) -> str:
        return "SlackAdapter(<redacted>)"

    async def identify(self) -> None:
        """``auth.test`` with the bot token: who are we (and is the token any good)."""
        body = await slack_api.call(self._transport, self._bot_token, slack_api.METHOD_AUTH_TEST)
        user_id, bot_id = body.get("user_id"), body.get("bot_id")
        self.bot_user_id = user_id if isinstance(user_id, str) else None
        self.bot_id = bot_id if isinstance(bot_id, str) else None

    async def open_connection(self) -> str:
        """A fresh single-use ``wss://`` URL for Socket Mode (app-level token)."""
        body = await slack_api.call(self._transport, self._app_token, slack_api.METHOD_CONNECTIONS_OPEN)
        url = body.get("url")
        if not isinstance(url, str) or not url.startswith("wss://"):
            raise ProviderPayloadError(PAYLOAD_INVALID)
        return url

    def normalize(self, payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
        event = payload.get("event")
        if not isinstance(event, dict):
            raise ProviderPayloadError(PAYLOAD_INVALID)
        kind = event.get("type")
        channel, ts = event.get("channel"), event.get("ts")
        if kind not in (EVENT_APP_MENTION, EVENT_MESSAGE) or not isinstance(channel, str) or not isinstance(ts, str):
            raise ProviderPayloadError(IGNORED_EVENT)
        subtype = event.get("subtype") or ""
        if subtype not in TALKING_SUBTYPES and subtype != SUBTYPE_BOT:
            raise ProviderPayloadError(IGNORED_EVENT)
        user, bot_id = event.get("user"), event.get("bot_id")
        if (self.bot_id and bot_id == self.bot_id) or (self.bot_user_id and user == self.bot_user_id):
            # Our own reply echoed back: answering it would loop forever.
            raise ProviderPayloadError(SELF_MESSAGE)
        sender = user if isinstance(user, str) and user else bot_id
        if not isinstance(sender, str) or not sender:
            raise ProviderPayloadError(PAYLOAD_INVALID)
        is_dm = event.get("channel_type") == CHANNEL_TYPE_IM
        thread = event.get("thread_ts")
        thread = thread if isinstance(thread, str) and thread else (None if is_dm else ts)
        raw_text = event.get("text")
        raw_text = raw_text if isinstance(raw_text, str) else ""
        mention = f"<@{self.bot_user_id}" if self.bot_user_id else None
        if kind == EVENT_MESSAGE and not is_dm and mention and mention in raw_text:
            # Slack also sends this as `app_mention` (same channel + ts); keep exactly one copy.
            raise ProviderPayloadError(IGNORED_EVENT)
        peer: dict[str, object] = {"type": PEER_TYPE_DM if is_dm else PEER_TYPE_CHANNEL, "id": channel}
        if thread:
            peer["thread"] = thread
        team = payload.get("team_id") or event.get("team")
        if isinstance(team, str) and team:
            peer["workspace"] = team
        message = slack_media.message_body(event, from_mrkdwn(raw_text))
        message["id"] = ts
        message["mentioned"] = kind == EVENT_APP_MENTION or bool(mention and mention in raw_text)
        message["permalink"] = f"{PERMALINK_ROOT}/{channel}/p{ts.replace('.', '')}"
        return {
            "schema_version": 1,
            "event_id": f"{EVENT_ID_PREFIX}:{channel}:{ts}",
            "provider": ChannelProvider.SLACK,
            "account_id": account_id,
            "peer": peer,
            "sender": {"id": sender, "is_bot": bool(bot_id) or subtype == SUBTYPE_BOT},
            "message": message,
            "reply_target": {"thread_ts": thread} if thread else {},
            "received_at": int(time.time() * 1000),
        }

    def pending_attachments(self, event: ChannelInboundEvent) -> list[AttachmentRef]:
        message = event["message"]
        refs = message.get("refs") if isinstance(message, dict) else None
        return list(refs) if isinstance(refs, list) else []

    async def fetch_attachment(self, ref: AttachmentRef) -> bytes:
        return await slack_media.download(self._transport, self._bot_token, ref)

    async def send(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        text = request["message"].get("text")
        rendered = to_mrkdwn(text if isinstance(text, str) else "")
        first_ts: str | None = None
        try:
            for chunk in split_text(rendered):
                body = await slack_api.call(
                    self._transport,
                    self._bot_token,
                    slack_api.METHOD_POST_MESSAGE,
                    {"channel": _channel(request), "text": chunk, "mrkdwn": True, **_thread(request)},
                )
                ts = body.get("ts")
                first_ts = first_ts or (ts if isinstance(ts, str) else None)
        except slack_api.SlackApiError as error:
            return failed(request, error)
        return delivered(request, first_ts)

    async def edit(self, request: ChannelOutboundRequest) -> ChannelOutboundAck:
        """``chat.update`` — how a streamed reply (or the placeholder) grows in place."""
        message = request["message"]
        target, text = message.get("target_message_id"), message.get("text")
        if not isinstance(target, str) or not target:
            return failed(request, slack_api.SlackApiError(EDIT_TARGET_MISSING))
        rendered = to_mrkdwn(text if isinstance(text, str) else "")[:MAX_TEXT_CHARS]
        try:
            await slack_api.call(
                self._transport,
                self._bot_token,
                slack_api.METHOD_UPDATE,
                {"channel": _channel(request), "ts": target, "text": rendered},
            )
        except slack_api.SlackApiError as error:
            return failed(request, error)
        return delivered(request, target)

    async def send_attachment(
        self,
        request: ChannelOutboundRequest,
        attachment: OutboundAttachment,
    ) -> ChannelOutboundAck:
        try:
            await slack_media.upload(
                self._transport,
                self._bot_token,
                attachment,
                channel=_channel(request),
                thread_ts=_thread(request).get("thread_ts"),
            )
        except slack_api.SlackApiError as error:
            return failed(request, error)
        return delivered(request, None)


def split_text(text: str) -> list[str]:
    """Chunks under Slack's limit, preferring to cut at a line break."""
    chunks: list[str] = []
    while len(text) > MAX_TEXT_CHARS:
        cut = text.rfind("\n", 0, MAX_TEXT_CHARS)
        cut = cut if cut > 0 else MAX_TEXT_CHARS
        chunks.append(text[:cut])
        text = text[cut:].lstrip("\n")
    chunks.append(text)
    return chunks


def _channel(request: ChannelOutboundRequest) -> str:
    channel = request["peer"].get("id")
    if not isinstance(channel, str) or not channel:
        raise ProviderPayloadError(PAYLOAD_INVALID)
    return channel


def _thread(request: ChannelOutboundRequest) -> dict[str, str]:
    """Reply in the thread the message came from; the peer's thread is the fallback."""
    for source in (request.get("reply_target"), request.get("peer")):
        if isinstance(source, dict):
            value = source.get("thread_ts") or source.get("thread")
            if isinstance(value, str) and value:
                return {"thread_ts": value}
    return {}


def delivered(request: ChannelOutboundRequest, provider_message_id: str | None) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.DELIVERED,
        "provider_message_id": provider_message_id,
        "retryable": False,
        "error_code": None,
        "completed_at": int(time.time() * 1000),
    }


def failed(request: ChannelOutboundRequest, error: slack_api.SlackApiError) -> ChannelOutboundAck:
    return {
        "schema_version": 1,
        "delivery_id": request["delivery_id"],
        "status": ChannelDeliveryStatus.FAILED,
        "provider_message_id": None,
        "retryable": error.retryable,
        "error_code": str(error),
        "completed_at": int(time.time() * 1000),
    }
