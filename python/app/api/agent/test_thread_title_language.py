"""起标题的目标语言判断（P-035 补）：按文字体系统计，判断不出来才用界面语言。"""

from __future__ import annotations

import pytest

from app.api.agent.thread_title_language import LANGUAGE_ENGLISH, locale_language, title_language

CHINESE = "Chinese (keep the simplified or traditional characters the message uses)"
LATIN_SAME = "the same language as the message (Latin script)"


@pytest.mark.parametrize(
    ("message", "ui_locale", "expected"),
    [
        ("What are three simple ways to keep a houseplant healthy during winter?", "zh-CN", LANGUAGE_ENGLISH),
        ("冬天怎么养绿植", "en-US", CHINESE),
        # 中文句子里夹英文标识符：中文按字计份，仍判为中文。
        ("请帮我修一下 useEffect 里的 bug", "en-US", CHINESE),
        ("冬に観葉植物を元気に保つ方法は？", "zh-CN", "Japanese"),
        ("겨울철 화분 관리 방법", "zh-CN", "Korean"),
        ("Comment garder une plante verte en hiver", "zh-CN", LATIN_SAME),
        ("Как ухаживать за растениями зимой", "zh-CN", "the same language as the message (Cyrillic script)"),
        # 没有文字：用界面语言。
        ("1 + 1 = ?", "ja-JP", "Japanese"),
        ("```\n42\n```", "zh-TW", "Traditional Chinese"),
    ],
)
def test_title_language(message: str, ui_locale: str, expected: str) -> None:
    assert title_language(message, ui_locale) == expected


def test_tied_scripts_fall_back_to_ui_locale() -> None:
    assert title_language("好 hello", "de-DE") == "German"


def test_unknown_locale_is_named_verbatim() -> None:
    assert locale_language("xx-YY") == "the language of the locale xx-YY"
    assert locale_language("en_GB") == LANGUAGE_ENGLISH
