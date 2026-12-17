"""DingTalk markdown quirks and the notification title."""

from connector_app.providers.dingtalk_markdown import FALLBACK_TITLE, MAX_TITLE_CHARS, render, title


def test_numbered_list_after_a_paragraph_gets_its_blank_line() -> None:
    assert render("步骤如下：\n1. 打开\n2. 保存") == "步骤如下：\n\n1. 打开\n2. 保存"


def test_a_list_that_already_has_room_is_left_alone() -> None:
    text = "步骤如下：\n\n1. 打开\n2. 保存"
    assert render(text) == text


def test_indented_code_fences_are_dedented_but_their_body_is_not() -> None:
    assert render("- 例子\n  ```python\n  x = 1\n  ```") == "- 例子\n```python\n  x = 1\n```"


def test_title_is_the_first_line_without_markdown_marks() -> None:
    assert title("## **结论**：可以上线\n细节……") == "结论：可以上线"
    assert title("\n\n> 引用一句") == "引用一句"


def test_title_skips_a_leading_code_fence_and_is_bounded() -> None:
    assert title("```\ncode\n```") == "code"
    assert len(title("很" * 100)) == MAX_TITLE_CHARS
    assert title("") == FALLBACK_TITLE
