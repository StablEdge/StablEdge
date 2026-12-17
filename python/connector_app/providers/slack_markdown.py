"""Markdown (what the model writes) → Slack ``mrkdwn`` (what Slack renders).

Slack's dialect differs in the places a reply hits most: ``*bold*`` instead of ``**bold**``,
``_italic_``, ``~strike~``, ``<url|label>`` links, no headings, and ``&<>`` must be escaped
everywhere except inside the link/mention syntax we generate ourselves. Code (fenced and
inline) is passed through untouched apart from escaping: converting asterisks inside a code
block would corrupt the code.

Inbound goes the other way only as far as the model needs: ``<@U123>`` mentions of the bot
are stripped, links unwrapped, entities unescaped.
"""

import re

FENCE = "```"
#: Placeholder for protected spans; uses control characters no reply will contain.
_HOLD = "\x00{}\x00"
_HOLD_PATTERN = re.compile(r"\x00(\d+)\x00")

_INLINE_CODE = re.compile(r"`[^`\n]+`")
_LINK = re.compile(r"\[([^\]\n]+)\]\((https?://[^)\s]+)\)")
_BOLD = re.compile(r"\*\*(.+?)\*\*|__(.+?)__")
_ITALIC = re.compile(r"(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])")
_STRIKE = re.compile(r"~~(.+?)~~")
_HEADING = re.compile(r"^#{1,6}\s+(.+?)\s*#*\s*$", re.MULTILINE)
_BULLET = re.compile(r"^(\s*)[-*+]\s+", re.MULTILINE)

_INBOUND_MENTION = re.compile(r"<@[A-Z0-9]+(?:\|[^>]*)?>")
_INBOUND_LINK = re.compile(r"<(https?://[^|>]+)(?:\|([^>]*))?>")
_INBOUND_CHANNEL = re.compile(r"<#[A-Z0-9]+\|([^>]*)>")
_INBOUND_SPECIAL = re.compile(r"<!(here|channel|everyone)(?:\|[^>]*)?>")

BULLET = "•"


def escape(text: str) -> str:
    """The three characters Slack treats as control syntax."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def unescape(text: str) -> str:
    return text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")


def to_mrkdwn(markdown: str) -> str:
    """Convert one reply. Never raises; unknown syntax is left as plain text."""
    held: list[str] = []

    def hold(value: str) -> str:
        held.append(value)
        return _HOLD.format(len(held) - 1)

    parts = markdown.split(FENCE)
    out: list[str] = []
    for index, part in enumerate(parts):
        closed = index < len(parts) - 1
        if index % 2 == 1 and closed:
            out.append(hold(f"{FENCE}{escape(_code_body(part))}{FENCE}"))
            continue
        # An unclosed fence is not code: put the backticks back and treat it as prose.
        segment = part if index % 2 == 0 else FENCE + part
        segment = _INLINE_CODE.sub(lambda m: hold(escape(m.group(0))), segment)
        segment = _LINK.sub(lambda m: hold(f"<{m.group(2)}|{escape(m.group(1))}>"), segment)
        segment = escape(segment)
        segment = _HEADING.sub(lambda m: hold(f"*{m.group(1)}*"), segment)
        segment = _BOLD.sub(lambda m: hold(f"*{m.group(1) or m.group(2)}*"), segment)
        segment = _ITALIC.sub(lambda m: f"_{m.group(1)}_", segment)
        segment = _STRIKE.sub(lambda m: f"~{m.group(1)}~", segment)
        segment = _BULLET.sub(lambda m: f"{m.group(1)}{BULLET} ", segment)
        out.append(segment)
    joined = "".join(out)
    # Held spans may nest (a link inside a heading), so restore until nothing is left.
    while _HOLD_PATTERN.search(joined):
        joined = _HOLD_PATTERN.sub(lambda m: held[int(m.group(1))], joined)
    return joined


def _code_body(part: str) -> str:
    """Fence contents without the language tag; Slack would print ``python`` as code."""
    first, newline, rest = part.partition("\n")
    if newline and first.strip() and " " not in first.strip():
        return rest
    return part.lstrip("\n")


def from_mrkdwn(text: str) -> str:
    """Inbound text → what the model should read."""
    text = _INBOUND_MENTION.sub("", text)
    text = _INBOUND_CHANNEL.sub(lambda m: f"#{m.group(1)}", text)
    text = _INBOUND_SPECIAL.sub(lambda m: f"@{m.group(1)}", text)
    text = _INBOUND_LINK.sub(lambda m: m.group(2) or m.group(1), text)
    return unescape(text).strip()
