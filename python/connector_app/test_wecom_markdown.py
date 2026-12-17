"""WeCom markdown_v2 subset conversion and byte-bounded splitting."""

from connector_app.providers import wecom_markdown


def test_strikethrough_loses_its_marks_but_keeps_the_words() -> None:
    assert wecom_markdown.render("价格 ~~100~~ 80 元") == "价格 100 80 元"


def test_html_is_dropped_and_line_breaking_tags_become_newlines() -> None:
    rendered = wecom_markdown.render("第一行<br>第二行<b>粗</b><div>块</div>")
    assert rendered == "第一行\n第二行粗块\n"


def test_supported_markdown_passes_through_unchanged() -> None:
    text = "# 标题\n**粗体** *斜体* `code`\n> 引用\n- 列表\n[链接](https://example.invalid)\n| a | b |\n|---|---|"
    assert wecom_markdown.render(text) == text


def test_code_fences_are_literal() -> None:
    text = "看这里：\n```html\n<br> ~~keep~~\n```\n~~gone~~"
    assert wecom_markdown.render(text) == "看这里：\n```html\n<br> ~~keep~~\n```\ngone"


def test_comparison_operators_are_not_mistaken_for_tags() -> None:
    assert wecom_markdown.render("a < b and c > d") == "a < b and c > d"


def test_split_is_bounded_in_bytes_not_characters() -> None:
    text = ("啊" * 30 + "\n") * 20
    pieces = wecom_markdown.split(text, limit=200)
    assert all(len(piece.encode()) <= 200 for piece in pieces)
    assert "".join(pieces) == text


def test_split_never_cuts_a_multibyte_character() -> None:
    pieces = wecom_markdown.split("汉" * 500, limit=100)
    assert all(len(piece.encode()) <= 100 for piece in pieces)
    assert "".join(pieces) == "汉" * 500


def test_a_split_code_block_is_closed_and_reopened() -> None:
    text = "```\n" + "line\n" * 60 + "```"
    pieces = wecom_markdown.split(text, limit=120)
    assert len(pieces) > 1
    assert pieces[0].endswith("\n```")
    assert pieces[1].startswith("```\n")
    assert all(len(piece.encode()) <= 120 for piece in pieces)


def test_short_text_is_one_piece_and_head_is_the_first() -> None:
    assert wecom_markdown.split("hi") == ["hi"]
    assert wecom_markdown.head("a\n" * 200, limit=50) == wecom_markdown.split("a\n" * 200, limit=50)[0]
