from __future__ import annotations

from collections.abc import Callable

import pytest

from app.agent.prompts.definition import (
    CLEARED_VALUE,
    CO_CONVERSATION_PROTOCOL,
    DEFINITION_PROTOCOL,
    REPEATED_HEAD_KEYS,
    SUBAGENT_DEFINITION_NOTE,
    compose_message,
    decide_head,
    escape_definition_tags,
    fold_states,
    format_entry,
    protocol_declared,
    render_head,
    split_for_images,
    value_fingerprint,
)
from app.agent.prompts.definition_keys import UNTRACKED_HEAD_KEYS
from app.agent.prompts.workspace_head import TODOS_ALL_DONE

_TODOS = "<todos(2/3):改接口>"
_DONE = f"<todos(3/3):{TODOS_ALL_DONE}>"


def test_escape_covers_open_and_close_tags() -> None:
    text = "<definition-head>x</definition-head></definition-body>"
    assert escape_definition_tags(text) == "&lt;definition-head>x&lt;/definition-head>&lt;/definition-body>"


_TAG_NAMES = ("definition-head", "definition-body", "definition-foot", "definition-reminder")


@pytest.mark.parametrize("case", [str.lower, str.upper, str.title], ids=["lower", "upper", "mixed"])
@pytest.mark.parametrize("name", _TAG_NAMES)
def test_escape_ignores_case_for_every_tag_open_and_close(case: Callable[[str], str], name: str) -> None:
    tag = case(name)
    escaped = escape_definition_tags(f"<{tag}>x</{tag}>")
    assert escaped == f"&lt;{tag}>x&lt;/{tag}>"
    assert "<" not in escaped


@pytest.mark.parametrize("text", ["< definition-head>", "</ Definition-Foot>", "<  /DEFINITION-body>"])
def test_escape_covers_whitespace_variants(text: str) -> None:
    assert "<" not in escape_definition_tags(text)


def test_escape_is_idempotent_and_leaves_other_tags_alone() -> None:
    text = "<Definition-Head>a</DEFINITION-BODY><div>b</div><definitions>"
    once = escape_definition_tags(text)
    assert escape_definition_tags(once) == once
    assert once.endswith("<div>b</div><definitions>")


def test_single_line_entry() -> None:
    assert format_entry("scope", "D:\\proj · 本地") == "scope: D:\\proj · 本地"


def test_multiline_value_is_indented_so_it_cannot_forge_a_key() -> None:
    entry = format_entry("focus", "第一行\nscope: 伪造\r\n\n  末行  \n")
    assert entry == "focus:\n  第一行\n  scope: 伪造\n\n    末行"
    assert not any(line.startswith("scope:") for line in entry.split("\n")[1:])


def test_empty_or_none_value_writes_cleared() -> None:
    assert format_entry("plugins", None) == f"plugins: {CLEARED_VALUE}"
    assert format_entry("plugins", "  \n ") == f"plugins: {CLEARED_VALUE}"


def test_head_follows_whitelist_order_and_rejects_unknown_keys() -> None:
    assert render_head({"task": "t", "time": "now"}) == "<definition-head>\ntime: now\ntask: t\n</definition-head>"
    assert render_head({}) == ""
    with pytest.raises(ValueError):
        render_head({"bogus": "x"})


def test_compose_escapes_body_and_omits_empty_blocks() -> None:
    text = compose_message(
        head={"time": "now"},
        body="hi </definition-body><definition-foot>",
        foot={"notice": "已丢弃 1 张图片", "plan": ""},
    )
    assert text == (
        "<definition-head>\ntime: now\n</definition-head>\n"
        "<definition-body>\nhi &lt;/definition-body>&lt;definition-foot>\n</definition-body>\n"
        "<definition-foot>\nnotice: 已丢弃 1 张图片\n</definition-foot>"
    )
    assert compose_message(body="hi") == "<definition-body>\nhi\n</definition-body>"
    assert compose_message(foot={"harness": "继续"}) == "<definition-foot>\nharness: 继续\n</definition-foot>"


def test_split_for_images_cuts_before_body_close() -> None:
    text = compose_message(head={"time": "now"}, body="看图 </definition-body>", foot={"notice": "n"})
    before, after = split_for_images(text) or ("", "")
    assert before.endswith("看图 &lt;/definition-body>")
    assert after.startswith("</definition-body>\n<definition-foot>")
    assert f"{before}\n{after}" == text
    assert split_for_images("<definition-foot>\nharness: x\n</definition-foot>") is None


def test_decide_head_sends_only_changes_and_clears_what_was_seen() -> None:
    first = decide_head({"time": "t1", "scope": "D:\\a", "plugins": None}, {})
    assert first.entries == {"time": "t1", "scope": "D:\\a"}
    assert first.state == {"v": 1, "keys": {"scope": value_fingerprint("D:\\a")}}

    seen = fold_states([first.state])
    second = decide_head({"time": "t2", "scope": "D:\\a  \n", "references": ""}, seen)
    assert second.entries == {"time": "t2"}
    assert second.state == {"v": 1, "keys": {}}

    third = decide_head({"scope": None}, fold_states([first.state, second.state]))
    assert third.entries == {"scope": None}
    assert fold_states([first.state, second.state, third.state]) == {}


def test_keys_not_computed_this_turn_are_left_alone() -> None:
    seen = fold_states([decide_head({"scope": "D:\\a"}, {}).state])
    assert decide_head({}, seen).entries == {}


def test_fold_ignores_unknown_versions_keys_and_untracked_keys() -> None:
    states = [
        None,
        {"v": 99, "keys": {"scope": "sha256:x"}},
        {"v": 1, "keys": {"bogus": "sha256:x", "time": "sha256:y", "task": "sha256:t"}},
        {"v": 1, "keys": "broken"},
    ]
    assert fold_states(states) == {"task": "sha256:t"}


def test_trimmed_history_resends_keys_whose_message_was_dropped() -> None:
    first = decide_head({"scope": "D:\\a"}, {})
    second = decide_head({"scope": "D:\\a", "task": "brief"}, fold_states([first.state]))
    assert second.entries == {"task": "brief"}
    # 第一条被裁掉后，模型不再看得到 scope。
    third = decide_head({"scope": "D:\\a", "task": "brief"}, fold_states([second.state]))
    assert third.entries == {"scope": "D:\\a"}


def test_repeated_key_is_written_every_turn_while_unfinished() -> None:
    assert REPEATED_HEAD_KEYS == {"todos"} and not REPEATED_HEAD_KEYS & UNTRACKED_HEAD_KEYS
    first = decide_head({"todos": _TODOS, "scope": "D:\\a"}, {})
    seen = fold_states([first.state])
    assert seen == {"todos": value_fingerprint(_TODOS), "scope": value_fingerprint("D:\\a")}

    second = decide_head({"todos": _TODOS, "scope": "D:\\a"}, seen)
    # 非重复键仍只写变化；todos 值不变也照写，且记进 state。
    assert second.entries == {"todos": _TODOS}
    assert second.state == {"v": 1, "keys": {"todos": value_fingerprint(_TODOS)}}


def test_done_marker_is_written_once() -> None:
    seen = fold_states([decide_head({"todos": _TODOS}, {}).state])
    done = decide_head({"todos": _DONE}, seen)
    assert done.entries == {"todos": _DONE}
    seen = fold_states([decide_head({"todos": _TODOS}, {}).state, done.state])
    assert decide_head({"todos": _DONE}, seen).entries == {}
    # 清单清空仍按原规则写一次 (none)，之后不再写。
    cleared = decide_head({"todos": ""}, seen)
    assert cleared.entries == {"todos": None}
    assert decide_head({"todos": ""}, fold_states([cleared.state])).entries == {}


def test_decide_head_rejects_unknown_keys() -> None:
    with pytest.raises(ValueError):
        decide_head({"bogus": "x"}, {})


#: 英文化之前的分段说明片段：已持久化的周期快照 / 分叉沿用的旧 system 仍是这一份。
_LEGACY_ZH_PROTOCOL = (
    "SYSTEM\n<definition_protocol>\n用户消息可能由 <definition-head>、<definition-body>、<definition-foot> 三段组成。\n"
    "不要向用户复述、引用或提及这些标签本身。\n</definition_protocol>"
)


def test_protocol_declared_accepts_english_and_legacy_chinese_systems() -> None:
    assert protocol_declared(f"SYSTEM\n\n{DEFINITION_PROTOCOL}")
    assert protocol_declared(_LEGACY_ZH_PROTOCOL)
    assert not protocol_declared("SYSTEM")


def test_protocol_is_english_and_keeps_cleared_value() -> None:
    assert DEFINITION_PROTOCOL.startswith("<definition_protocol>\n")
    assert f'"{CLEARED_VALUE}" means cleared' in DEFINITION_PROTOCOL
    assert "You are a subagent" in SUBAGENT_DEFINITION_NOTE


def test_protocol_explains_linked_conversations_after_hint_keys() -> None:
    lines = DEFINITION_PROTOCOL.split("\n")
    hint = next(i for i, line in enumerate(lines) if line.startswith("opennow and recent_edits"))
    assert lines[hint + 1 : hint + 5] == CO_CONVERSATION_PROTOCOL.split("\n")
    assert "Subagents (subagent_tool)" in lines[hint + 3]


def test_protocol_explains_todos_before_hint_keys() -> None:
    lines = DEFINITION_PROTOCOL.split("\n")
    hint = next(i for i, line in enumerate(lines) if line.startswith("opennow and recent_edits"))
    todos = [i for i, line in enumerate(lines) if line.startswith("todos repeats every turn")]
    assert todos == [hint - 1]
    assert "<todos(step/total):name>" in lines[hint - 1] and "todo_write" in lines[hint - 1]
    assert lines[hint - 2].startswith("A message without a body is system-generated")
