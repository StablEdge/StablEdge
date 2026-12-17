"""Agent Markdown → what DingTalk's ``markdown`` message actually renders.

Agent replies are Markdown already; sent as ``text`` they arrive as raw ``**`` and ``#``. The
``markdown`` message renders a subset, with two quirks that bite agent output:

* A numbered list straight after a paragraph line is not recognised as a list unless a blank
  line separates them.
* An indented code fence (inside a list item, say) is not recognised as a fence at all, and
  the whole block renders as one run-on paragraph.

The message also needs a ``title``: it is what the notification and the chat list preview
show, so it is taken from the reply's first line rather than a fixed product name.
"""

import re

_NUMBERED = re.compile(r"^\d+[.)]\s")
_LEADING_MARKS = re.compile(r"^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)")
_INLINE_MARKS = re.compile(r"[*_`~]")
#: DingTalk truncates the preview anyway; a long title only pushes the useful part off-screen.
MAX_TITLE_CHARS = 24
FALLBACK_TITLE = "新消息"


def render(text: str) -> str:
    out: list[str] = []
    previous = ""
    for line in text.split("\n"):
        stripped = line.strip()
        if _NUMBERED.match(stripped) and previous and not _NUMBERED.match(previous):
            out.append("")
        out.append(stripped if stripped.startswith("```") else line)
        previous = stripped
    return "\n".join(out)


def title(text: str) -> str:
    for line in text.split("\n"):
        plain = _INLINE_MARKS.sub("", _LEADING_MARKS.sub("", line.strip())).strip()
        if plain and not plain.startswith("```"):
            return plain if len(plain) <= MAX_TITLE_CHARS else plain[: MAX_TITLE_CHARS - 1] + "…"
    return FALLBACK_TITLE
