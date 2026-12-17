"""起标题时判断首条消息的主要语言（P-035 补）。

小模型容易被提示词的语言带偏，所以不能只写「跟用户的语言一致」，要在指令里点名目标语言。
做法：先按字符所属的文字体系统计首条消息。中日韩文字一个字算一份；拼音文字（拉丁、西里尔等）
一个词算一份，这样中文句子里夹几个英文标识符时，仍判为中文。拉丁字母再看英文常用虚词的占比，
够了才判为英文，否则只说「与消息同一种语言」。判断不出来（没有文字，或两种文字份数打平）时，
退回界面语言。
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from typing import Final

SCRIPT_HAN: Final = "han"
SCRIPT_KANA: Final = "kana"
SCRIPT_HANGUL: Final = "hangul"
SCRIPT_LATIN: Final = "latin"
SCRIPT_CYRILLIC: Final = "cyrillic"
SCRIPT_GREEK: Final = "greek"
SCRIPT_ARABIC: Final = "arabic"
SCRIPT_HEBREW: Final = "hebrew"
SCRIPT_DEVANAGARI: Final = "devanagari"
SCRIPT_BENGALI: Final = "bengali"
SCRIPT_THAI: Final = "thai"

#: 码位区间 → 文字体系。中日韩文字和假名按字计份，其余按词计份。
_SCRIPT_RANGES: Final[tuple[tuple[int, int, str], ...]] = (
    (0x3400, 0x4DBF, SCRIPT_HAN),
    (0x4E00, 0x9FFF, SCRIPT_HAN),
    (0xF900, 0xFAFF, SCRIPT_HAN),
    (0x3040, 0x30FF, SCRIPT_KANA),
    (0x31F0, 0x31FF, SCRIPT_KANA),
    (0x1100, 0x11FF, SCRIPT_HANGUL),
    (0x3130, 0x318F, SCRIPT_HANGUL),
    (0xAC00, 0xD7AF, SCRIPT_HANGUL),
    (0x0041, 0x005A, SCRIPT_LATIN),
    (0x0061, 0x007A, SCRIPT_LATIN),
    (0x00C0, 0x024F, SCRIPT_LATIN),
    (0x0370, 0x03FF, SCRIPT_GREEK),
    (0x0400, 0x04FF, SCRIPT_CYRILLIC),
    (0x0590, 0x05FF, SCRIPT_HEBREW),
    (0x0600, 0x06FF, SCRIPT_ARABIC),
    (0x0900, 0x097F, SCRIPT_DEVANAGARI),
    (0x0980, 0x09FF, SCRIPT_BENGALI),
    (0x0E00, 0x0E7F, SCRIPT_THAI),
)
#: 按字计份的文字（字与字之间没有空格）。
_PER_CHARACTER_SCRIPTS: Final = frozenset({SCRIPT_HAN, SCRIPT_KANA, SCRIPT_HANGUL})

#: 判出的文字体系 → 指令里点名的目标语言（英文写法，和英文 system 提示词一致）。
_SCRIPT_LANGUAGE: Final[dict[str, str]] = {
    SCRIPT_HAN: "Chinese (keep the simplified or traditional characters the message uses)",
    SCRIPT_KANA: "Japanese",
    SCRIPT_HANGUL: "Korean",
    SCRIPT_GREEK: "Greek",
    SCRIPT_HEBREW: "Hebrew",
    SCRIPT_BENGALI: "Bengali",
    SCRIPT_THAI: "Thai",
    SCRIPT_CYRILLIC: "the same language as the message (Cyrillic script)",
    SCRIPT_ARABIC: "the same language as the message (Arabic script)",
    SCRIPT_DEVANAGARI: "the same language as the message (Devanagari script)",
    SCRIPT_LATIN: "the same language as the message (Latin script)",
}
LANGUAGE_ENGLISH: Final = "English"

#: 英文常用虚词。拉丁字母的消息里，这些词占全部词数的比例达到下限才判为英文。
_ENGLISH_FUNCTION_WORDS: Final = frozenset(
    {
        "a", "an", "the", "and", "or", "but", "of", "to", "in", "on", "for", "with",
        "at", "by", "from", "is", "are", "was", "were", "be", "do", "does", "did",
        "how", "what", "why", "when", "where", "which", "who", "can", "could",
        "should", "would", "will", "i", "you", "my", "me", "we", "it", "this",
        "that", "please", "help", "during", "about", "into", "some", "any",
    }
)  # fmt: skip
ENGLISH_FUNCTION_WORD_MIN_RATIO: Final = 0.2
_WORD_RE: Final = re.compile(r"[^\W\d_]+", re.UNICODE)

#: 界面语言 → 目标语言；先按完整 locale 查，再按语言部分查。
_LOCALE_LANGUAGE: Final[dict[str, str]] = {
    "zh-cn": "Simplified Chinese",
    "zh-tw": "Traditional Chinese",
    "zh-hk": "Traditional Chinese",
    "zh": "Chinese",
    "en": LANGUAGE_ENGLISH,
    "ja": "Japanese",
    "ko": "Korean",
    "de": "German",
    "es": "Spanish",
    "fr": "French",
    "pt": "Portuguese",
    "ru": "Russian",
    "ar": "Arabic",
    "bn": "Bengali",
    "th": "Thai",
    "ms": "Malay",
}


def _script_of(char: str) -> str | None:
    point = ord(char)
    for low, high, script in _SCRIPT_RANGES:
        if low <= point <= high:
            return script
    return None


def _script_shares(text: str) -> Counter[str]:
    """各文字体系的份数：按字计份的文字逐字数，其余按词（同一文字的连续字母）数。"""
    shares: Counter[str] = Counter()
    previous: str | None = None
    for char in text:
        script = _script_of(char) if unicodedata.category(char).startswith("L") else None
        if script in _PER_CHARACTER_SCRIPTS:
            shares[script] += 1
        elif script is not None and script != previous:
            shares[script] += 1
        previous = script
    # 日文是汉字和假名混写：有假名就把汉字一起算进日文。
    if shares[SCRIPT_KANA]:
        shares[SCRIPT_KANA] += shares.pop(SCRIPT_HAN, 0)
    return shares


def _looks_english(text: str) -> bool:
    words = [word.lower() for word in _WORD_RE.findall(text) if _script_of(word[0]) == SCRIPT_LATIN]
    if not words:
        return False
    hits = sum(word in _ENGLISH_FUNCTION_WORDS for word in words)
    return hits / len(words) >= ENGLISH_FUNCTION_WORD_MIN_RATIO


def locale_language(ui_locale: str) -> str:
    """界面语言对应的目标语言；表里没有时原样写出 locale。"""
    key = (ui_locale or "").strip().lower().replace("_", "-")
    named = _LOCALE_LANGUAGE.get(key) or _LOCALE_LANGUAGE.get(key.split("-")[0])
    return named or f"the language of the locale {ui_locale}"


def title_language(first_message: str, ui_locale: str) -> str:
    """标题要用的语言（英文写法）。判断不出来时用界面语言。"""
    ranked = _script_shares(first_message).most_common(2)
    if not ranked or (len(ranked) > 1 and ranked[0][1] == ranked[1][1]):
        return locale_language(ui_locale)
    script = ranked[0][0]
    if script == SCRIPT_LATIN and _looks_english(first_message):
        return LANGUAGE_ENGLISH
    return _SCRIPT_LANGUAGE[script]
