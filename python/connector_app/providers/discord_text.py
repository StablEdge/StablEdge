"""Discord message shapes: inbound ``MESSAGE_CREATE`` → our body, outbound text → 2000-char pieces.

Pure functions only, so the splitting and mention rules are testable without a gateway.
"""

import re

from connector_app.providers.base import AttachmentRef, ProviderPayloadError

#: Discord rejects ``content`` above 2000 characters.
MAX_TEXT_CHARS = 2000
#: Prefer cutting at a line break, but not if that would leave a tiny first piece.
MIN_SEAM_FRACTION = 0.5
#: How many attachments of one message we forward; matches the Host's per-event cap.
MAX_INBOUND_ATTACHMENTS = 4
#: Message types a person produces (default, reply). Joins, pins, boosts are system noise.
USER_MESSAGE_TYPES = frozenset({0, 19})
ATTACHMENT_ID_PREFIX = "discord-"
UNSUPPORTED_NOTE = "[对方发来一条 {kind} 消息，当前无法读取其内容]"


def split_text(text: str) -> list[str]:
    """Cut ``text`` into pieces Discord accepts, preferring a line break as the seam.

    Code fences stay balanced: a piece that ends inside ``` gets a closing fence and the
    next piece reopens it, otherwise everything after the cut renders as code.
    """
    if len(text) <= MAX_TEXT_CHARS:
        return [text]
    pieces: list[str] = []
    rest = text
    reopen = ""
    while rest:
        if len(reopen) + len(rest) <= MAX_TEXT_CHARS:
            pieces.append(reopen + rest)
            break
        cut = _cut(rest, MAX_TEXT_CHARS - len(reopen))
        if _inside_fence(reopen + rest[:cut]):
            # Leave room for the closing fence this piece is about to get.
            cut = _cut(rest, MAX_TEXT_CHARS - len(reopen) - len(_FENCE_CLOSE))
        piece = reopen + rest[:cut]
        rest = rest[cut:]
        if _inside_fence(piece):
            pieces.append(piece.rstrip("\n") + _FENCE_CLOSE)
            reopen = _FENCE_OPEN
        else:
            pieces.append(piece)
            reopen = ""
    return pieces


_FENCE = "```"
_FENCE_CLOSE = "\n```"
_FENCE_OPEN = "```\n"


def _cut(rest: str, budget: int) -> int:
    seam = rest[:budget].rfind("\n")
    return seam + 1 if seam >= int(budget * MIN_SEAM_FRACTION) else budget


def _inside_fence(piece: str) -> bool:
    return piece.count(_FENCE) % 2 == 1


def strip_mentions(content: str, bot_user_id: str) -> str:
    """Drop ``<@id>`` / ``<@!id>`` pointing at us; the agent should see the question only."""
    if not bot_user_id:
        return content.strip()
    return re.sub(rf"<@!?{re.escape(bot_user_id)}>", " ", content).strip()


def mentions_user(message: dict[str, object], user_id: str) -> bool:
    mentions = message.get("mentions")
    if not user_id or not isinstance(mentions, list):
        return False
    return any(isinstance(item, dict) and item.get("id") == user_id for item in mentions)


def message_body(message: dict[str, object], bot_user_id: str) -> dict[str, object]:
    """``MESSAGE_CREATE`` → text / image / file / unsupported, with download refs on the side."""
    raw = message.get("content")
    text = strip_mentions(raw if isinstance(raw, str) else "", bot_user_id)
    refs = attachment_refs(message)
    if refs:
        kind = "image" if all(ref.mime_type.startswith("image/") for ref in refs) else "file"
        return {
            "type": kind,
            "text": text,
            "attachments": [
                {"attachment_id": ref.attachment_id, "name": ref.name, "mime_type": ref.mime_type} for ref in refs
            ],
            "refs": refs,
        }
    if text:
        return {"type": "text", "text": text}
    kind = _content_kind(message)
    if kind is None:
        # A bare "@bot" with nothing else: nothing to run, and answering it would be noise.
        raise ProviderPayloadError("CHANNEL_PROVIDER_PAYLOAD_INVALID")
    return {"type": "unsupported", "text": UNSUPPORTED_NOTE.format(kind=kind)}


def attachment_refs(message: dict[str, object]) -> list[AttachmentRef]:
    items = message.get("attachments")
    if not isinstance(items, list):
        return []
    refs: list[AttachmentRef] = []
    for item in items[:MAX_INBOUND_ATTACHMENTS]:
        if not isinstance(item, dict):
            continue
        attachment_id = item.get("id")
        url = item.get("url")
        if not isinstance(attachment_id, str) or not isinstance(url, str) or not url.startswith("https://"):
            continue
        name = item.get("filename")
        mime = item.get("content_type")
        refs.append(
            AttachmentRef(
                attachment_id=f"{ATTACHMENT_ID_PREFIX}{attachment_id}",
                handle={"url": url},
                name=name if isinstance(name, str) else "",
                mime_type=mime.split(";")[0].strip() if isinstance(mime, str) else "",
            )
        )
    return refs


def _content_kind(message: dict[str, object]) -> str | None:
    for key, label in (("sticker_items", "sticker"), ("embeds", "embed"), ("poll", "poll")):
        value = message.get(key)
        if value:
            return label
    return None
