"""QQ gateway dispatch → normalised inbound event, and the peer-id encoding both directions share.

Three message events carry a person talking to the bot, one per conversation kind:

* ``C2C_MESSAGE_CREATE`` — 1:1, addressed by ``author.user_openid``;
* ``GROUP_AT_MESSAGE_CREATE`` — someone @-ed the bot in a group, addressed by ``group_openid``;
* ``AT_MESSAGE_CREATE`` — someone @-ed the bot in a guild channel, addressed by ``channel_id``.

The three id spaces overlap in shape, and the send endpoint differs per kind, so the peer id
carries its kind as a prefix (``c2c:…`` / ``group:…`` / ``channel:…``). That keeps an outbound
request self-describing: a task delivery that only knows the peer id still reaches the right
endpoint, with no lookup table that a restart would empty.
"""

import re
import time
from typing import cast

from connector_app.generated_inbound import ChannelInboundEvent, ChannelProvider
from connector_app.providers.base import AttachmentRef, ProviderPayloadError
from connector_app.providers.qq_window import PEER_C2C, PEER_CHANNEL, PEER_GROUP

EVENT_C2C = "C2C_MESSAGE_CREATE"
EVENT_GROUP_AT = "GROUP_AT_MESSAGE_CREATE"
EVENT_CHANNEL_AT = "AT_MESSAGE_CREATE"
MESSAGE_EVENTS = frozenset({EVENT_C2C, EVENT_GROUP_AT, EVENT_CHANNEL_AT})

#: Event kind → (wire ``peer.type``, peer-id prefix kind).
PEER_TYPES: dict[str, str] = {PEER_C2C: "dm", PEER_GROUP: "group", PEER_CHANNEL: "channel"}
PEER_SEPARATOR = ":"
#: Guild channel messages embed the bot mention as ``<@!123>``; it is not part of what was said.
MENTION_PATTERN = re.compile(r"<@!?\d+>")
MAX_SENDER_NAME_CHARS = 64
MAX_ATTACHMENT_ID_CHARS = 128
IMAGE_MIME_PREFIX = "image/"
URL_SCHEME = "https:"
#: Wire slug. Spelled out (not ``ChannelProvider.QQ``) until the channel-v1 codegen has run.
PROVIDER_SLUG = "qq"


def peer_id(kind: str, raw_id: str) -> str:
    return f"{kind}{PEER_SEPARATOR}{raw_id}"


def split_peer(value: object) -> tuple[str, str]:
    """``"group:abc"`` → ``("group", "abc")``; anything else is a payload error."""
    if not isinstance(value, str):
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    kind, _, raw = value.partition(PEER_SEPARATOR)
    if kind not in PEER_TYPES or not raw:
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    return kind, raw


def _text(value: object) -> str:
    return value if isinstance(value, str) else ""


def _addressing(event_type: object, data: dict[str, object]) -> tuple[str, str, str, str]:
    """``(kind, raw peer id, sender id, sender name)`` for one message event."""
    author = data.get("author")
    author = author if isinstance(author, dict) else {}
    if event_type == EVENT_C2C:
        user = _text(author.get("user_openid")) or _text(author.get("id"))
        return PEER_C2C, user, user, ""
    if event_type == EVENT_GROUP_AT:
        member = _text(author.get("member_openid")) or _text(author.get("id"))
        return PEER_GROUP, _text(data.get("group_openid")), member, ""
    if event_type == EVENT_CHANNEL_AT:
        return PEER_CHANNEL, _text(data.get("channel_id")), _text(author.get("id")), _text(author.get("username"))
    raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")


def _refs(message_id: str, data: dict[str, object]) -> list[AttachmentRef]:
    items = data.get("attachments")
    refs: list[AttachmentRef] = []
    for index, item in enumerate(items if isinstance(items, list) else []):
        if not isinstance(item, dict):
            continue
        url = _text(item.get("url"))
        if not url:
            continue
        if url.startswith("//"):
            url = f"{URL_SCHEME}{url}"
        refs.append(
            AttachmentRef(
                attachment_id=f"qq-{message_id}-{index}"[:MAX_ATTACHMENT_ID_CHARS],
                handle={"url": url},
                name=_text(item.get("filename")),
                mime_type=_text(item.get("content_type")),
            )
        )
    return refs


def _body(message_id: str, data: dict[str, object]) -> dict[str, object]:
    words = MENTION_PATTERN.sub("", _text(data.get("content"))).strip()
    refs = _refs(message_id, data)
    if not refs:
        if not words:
            raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
        return {"type": "text", "text": words}
    all_images = all(ref.mime_type.startswith(IMAGE_MIME_PREFIX) for ref in refs)
    return {
        "type": "image" if all_images else "file",
        "text": words,
        "attachments": [
            {"attachment_id": ref.attachment_id, "name": ref.name, "mime_type": ref.mime_type} for ref in refs
        ],
        "refs": refs,
    }


def normalize(payload: dict[str, object], *, account_id: str) -> ChannelInboundEvent:
    """``payload`` is ``{"t": event type, "d": event data}`` as the gateway listener forwards it."""
    data = payload.get("d")
    if not isinstance(data, dict):
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    message_id = _text(data.get("id"))
    kind, raw_peer, sender_id, sender_name = _addressing(payload.get("t"), data)
    if not message_id or not raw_peer or not sender_id:
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    received_at = int(time.time() * 1000)
    sender: dict[str, object] = {"id": sender_id}
    if sender_name.strip():
        sender["name"] = sender_name.strip()[:MAX_SENDER_NAME_CHARS]
    return {
        "schema_version": 1,
        # Gateway resumes replay events; the Host's inbound gateway drops a repeated event id.
        "event_id": f"qq:{message_id}",
        "provider": cast(ChannelProvider, PROVIDER_SLUG),
        "account_id": account_id,
        "peer": {"type": PEER_TYPES[kind], "id": peer_id(kind, raw_peer)},
        "sender": sender,
        "message": _body(message_id, data),
        # Both fields are needed to answer: the id makes it a passive reply, the time bounds
        # the window during which that is still allowed.
        "reply_target": {"message_id": message_id, "received_at": received_at},
        "received_at": received_at,
    }
