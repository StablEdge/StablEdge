"""Agent Markdown → the subset WeCom's ``markdown_v2`` / ``stream`` content renders (doc 91770).

Rendered: headings, bold, italic, lists, quotes, links, images, rules, inline code, fenced code
and tables. Not rendered: strikethrough and HTML. Left alone they arrive as literal ``~~`` and
``<br>`` noise, so strikethrough loses its marks (the words stay) and HTML tags are dropped,
with line-breaking tags turned into real line breaks. Code fences are passed through verbatim:
what is inside a fence is meant literally.

Content is capped in **bytes** (UTF-8), not characters, so a Chinese reply hits the ceiling at
a third of the length an English one does. :func:`split` cuts on line breaks and never inside a
multi-byte character; a cut through an open code fence closes it and reopens it in the next
piece so both halves still render as code.
"""

import re

from connector_app.providers.wecom_constants import MAX_CONTENT_BYTES

_FENCE = "```"
_STRIKE = re.compile(r"~~(.+?)~~", re.DOTALL)
_BREAK_TAG = re.compile(r"<\s*(?:br|/p|/div|/li)\s*/?\s*>", re.IGNORECASE)
_HTML_TAG = re.compile(r"</?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?/?>")
#: Bytes kept free in every piece for the fence that closes / reopens a split code block.
_FENCE_RESERVE = len(("\n" + _FENCE).encode()) + len((_FENCE + "\n").encode())


def render(text: str) -> str:
    """Rewrite everything outside code fences into the supported subset."""
    out: list[str] = []
    prose: list[str] = []
    in_fence = False
    for line in text.split("\n"):
        if line.strip().startswith(_FENCE):
            if not in_fence:
                out.extend(_render_prose("\n".join(prose)).split("\n") if prose else [])
                prose = []
            out.append(line)
            in_fence = not in_fence
        elif in_fence:
            out.append(line)
        else:
            prose.append(line)
    if prose:
        out.extend(_render_prose("\n".join(prose)).split("\n"))
    return "\n".join(out)


def _render_prose(text: str) -> str:
    text = _STRIKE.sub(r"\1", text)
    text = _BREAK_TAG.sub("\n", text)
    return _HTML_TAG.sub("", text)


def split(text: str, limit: int = MAX_CONTENT_BYTES) -> list[str]:
    """Cut ``text`` into pieces of at most ``limit`` UTF-8 bytes, preferring line seams."""
    if len(text.encode()) <= limit:
        return [text]
    pieces: list[str] = []
    rest = text
    reopen = False
    budget = max(limit - _FENCE_RESERVE, 1)
    while rest:
        if reopen:
            rest = f"{_FENCE}\n{rest}"
        if len(rest.encode()) <= limit:
            pieces.append(rest)
            break
        cut = _cut_point(rest, budget)
        piece, rest = rest[:cut], rest[cut:]
        reopen = _opens_fence(piece)
        pieces.append(f"{piece.rstrip(chr(10))}\n{_FENCE}" if reopen else piece)
    return pieces


def head(text: str, limit: int = MAX_CONTENT_BYTES) -> str:
    """The first piece only: an in-progress stream frame shows the start, never a cut-off end."""
    return split(text, limit)[0]


def _cut_point(text: str, budget: int) -> int:
    """Largest character index whose prefix fits ``budget`` bytes, moved back to a line break."""
    size = 0
    index = 0
    while index < len(text):
        size += len(text[index].encode())
        if size > budget:
            break
        index += 1
    else:
        return len(text)
    seam = text.rfind("\n", 0, index)
    return seam + 1 if seam > 0 else max(index, 1)


def _opens_fence(piece: str) -> bool:
    fences = sum(1 for line in piece.split("\n") if line.strip().startswith(_FENCE))
    return fences % 2 == 1
