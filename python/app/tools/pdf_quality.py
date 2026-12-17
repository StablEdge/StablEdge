"""PDF 抽出文本的质量判定：乱码检测与招聘平台水印行过滤。

从 `pdf_tool.py` 原样拆出（换 PDF 库时顺带拆分以满足行数上限），判定逻辑与阈值
未改；阈值见 `pdf_constants.py`。这些函数只看文本，与用哪个 PDF 库无关。
"""

from __future__ import annotations

import logging
import re

from app.tools.pdf_constants import (
    GARBLED_HASH_LINE_RATIO,
    GARBLED_MIN_CHARS,
    GARBLED_MIN_LINES,
    GARBLED_READABLE_RATIO,
    WATERMARK_MIN_LINE_CHARS,
)

logger = logging.getLogger(__name__)

_READABLE_RE = re.compile(
    r"[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef"  # CJK + fullwidth punctuation
    r"a-zA-Z0-9"  # ASCII alphanumeric
    r"\s,.!?;:'\"\-()\[\]{}/\\@#$%&*+=<>~`"  # common punctuation / whitespace
    r"\u00c0-\u024f"  # Latin extended (accented)
    r"\u0400-\u04ff"  # Cyrillic
    r"\u3040-\u309f\u30a0-\u30ff"  # Hiragana + Katakana
    r"\uac00-\ud7af"  # Korean
    r"]"
)

_HASH_LINE_RE = re.compile(r"^[A-Za-z0-9_\-]{30,}$")

_WATERMARK_LINE_RE = re.compile(r"^[A-Fa-f0-9]{8,}[A-Za-z0-9_\-]{20,}$")


def is_watermark_line(line: str) -> bool:
    """Detect recruitment-platform watermark tokens (e.g. BOSS/Liepin hash lines)."""
    s = line.strip()
    if len(s) < WATERMARK_MIN_LINE_CHARS:
        return False
    if _HASH_LINE_RE.match(s):
        spaces = s.count(" ")
        if spaces == 0:
            return True
    if _WATERMARK_LINE_RE.match(s):
        return True
    return False


def strip_watermark_lines(text: str) -> str:
    """Remove watermark/hash lines from extracted text, return cleaned version."""
    lines = text.split("\n")
    cleaned = []
    stripped_count = 0
    for line in lines:
        if is_watermark_line(line):
            stripped_count += 1
        else:
            cleaned.append(line)
    if stripped_count > 0:
        logger.debug("Stripped %d watermark lines from PDF text", stripped_count)
    return "\n".join(cleaned)


def detect_garbled(text: str) -> bool:
    """Heuristic: detect garbled/encrypted/watermark-only text.

    Two checks:
    1. Classic garbled: <40% of non-whitespace chars are 'readable' (font encoding issues)
    2. Hash-dominated: >60% of non-empty lines are watermark hash tokens (platform protection)
    """
    stripped = re.sub(r"\s+", "", text)
    if len(stripped) < GARBLED_MIN_CHARS:
        return False
    readable = len(_READABLE_RE.findall(stripped))
    if readable / len(stripped) < GARBLED_READABLE_RATIO:
        return True

    non_empty_lines = [ln for ln in text.split("\n") if ln.strip()]
    if len(non_empty_lines) < GARBLED_MIN_LINES:
        return False
    hash_lines = sum(1 for ln in non_empty_lines if is_watermark_line(ln))
    if hash_lines / len(non_empty_lines) > GARBLED_HASH_LINE_RATIO:
        return True

    return False
