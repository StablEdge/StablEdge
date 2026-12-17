"""要原样透传的 Skill 结果（Q279）：判断口径、截断 / 预算 / 脱水 / 前缀 / 回放各路径。

口径（``skill_identity.needs_verbatim_skill_result``）：Skill 的 load / read_section / read_file / list_files
（不带 action 按 load 算），且正文 UTF-8 不超过 ``SKILL_MARKER_MAX_BYTES`` 字节（开头空白计入、不 strip）。
其余 Skill 结果与普通工具一样处理。样本一律是虚构文本。
"""

from __future__ import annotations

import pytest

from app.agent.context.config import (
    MICROCOMPACT_RECENT_PROTECTED_MESSAGES,
    MICROCOMPACT_TOOL_RESULT_MAX_CHARS,
)
from app.agent.context.microcompact import microcompact_history
from app.agent.context.tool_budget import (
    BUDGET_TRIM_MIN_CHARS,
    MAX_SINGLE_TOOL_RESULT_CHARS,
    MAX_TOOL_RESULTS_PER_TURN_CHARS,
    enforce_tool_result_budget,
    model_visible_overrides,
    replayed_tool_text,
    truncate_tool_result,
)
from app.agent.nodes.definition_reminder import escape_tool_messages
from app.agent.prompts.definition import tool_result_content
from app.agent.services.project_instruction_delivery import escape_rule_tags
from app.agent.services.repaired_arguments import ARGUMENTS_REPAIRED_FIELDS_KEY, with_call_notices
from app.agent.services.wrapped_arguments import ARGUMENTS_UNWRAPPED_KEY, with_unwrapped_notice
from app.agent.skill_identity import (
    SKILL_ARG_ACTION,
    SKILL_MARKER_MAX_BYTES,
    SKILL_TOOL_NAME,
    VERBATIM_SKILL_ACTIONS,
    needs_verbatim_skill_result,
    verbatim_call_ids,
    verbatim_result_indices,
)
from app.api.agent.contracts import HistoryItem
from app.api.agent.message_builder import _build_messages
from app.api.agent.stream_chunks import _TOOL_OUTPUT_MAX_CHARS, tool_result_output_fields
from app.llm.proxy.serialization import messages_to_dicts
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.skills.constants import (
    SKILL_ACTION_COPY_FILE,
    SKILL_ACTION_LIST_FILES,
    SKILL_ACTION_LOAD,
    SKILL_ACTION_READ_FILE,
    SKILL_ACTION_READ_SECTION,
    SKILL_ACTION_RUN_SCRIPT,
    SKILL_ACTION_SEARCH,
)

FAKE_MARKER = "FAKE-MARKER-1"
#: 三字节的中文字符，用来让字节数与字符数不同。
_WIDE = "中"
_WIDE_BYTES = len(_WIDE.encode("utf-8"))
_LEADING = "  \n\t"
_UNIT = "synthetic skill result body "
_NOTICE_META = {ARGUMENTS_UNWRAPPED_KEY: True, ARGUMENTS_REPAIRED_FIELDS_KEY: ["path"]}


def _big(size: int) -> str:
    return (_UNIT * (size // len(_UNIT) + 1))[:size]


def _bytes(text: str) -> int:
    return len(text.encode("utf-8"))


def _exact(total: int, prefix: str = "") -> str:
    """UTF-8 恰好 *total* 字节的文本：前缀 + 多字节字符 + ASCII 补齐。"""
    wide = (total - _bytes(prefix)) // _WIDE_BYTES
    text = prefix + _WIDE * wide
    return text + "a" * (total - _bytes(text))


def _args(action: str | None) -> dict:
    return {"skill_name": "fake"} if action is None else {"skill_name": "fake", SKILL_ARG_ACTION: action}


def _tm(call_id: str, content) -> ToolMessage:
    return ToolMessage(content=content, tool_call_id=call_id)


# --- 判断口径 -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "action", [SKILL_ACTION_LOAD, SKILL_ACTION_READ_SECTION, SKILL_ACTION_READ_FILE, SKILL_ACTION_LIST_FILES, None]
)
def test_read_actions_and_missing_action_are_verbatim(action: str | None) -> None:
    assert needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(action), FAKE_MARKER)


@pytest.mark.parametrize("action", [SKILL_ACTION_RUN_SCRIPT, SKILL_ACTION_SEARCH, SKILL_ACTION_COPY_FILE])
def test_other_actions_are_not_verbatim(action: str) -> None:
    assert not needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(action), FAKE_MARKER)


def test_verbatim_actions_are_exactly_the_four_read_actions() -> None:
    expected = {SKILL_ACTION_LOAD, SKILL_ACTION_READ_SECTION, SKILL_ACTION_READ_FILE, SKILL_ACTION_LIST_FILES}
    assert expected == VERBATIM_SKILL_ACTIONS


def test_other_tools_are_never_verbatim() -> None:
    assert not needs_verbatim_skill_result("office", _args(SKILL_ACTION_LOAD), FAKE_MARKER)


def test_byte_boundary_uses_utf8_bytes_not_characters() -> None:
    at_limit = _exact(SKILL_MARKER_MAX_BYTES)
    over = _exact(SKILL_MARKER_MAX_BYTES + 1)
    assert _WIDE in at_limit and len(at_limit) < SKILL_MARKER_MAX_BYTES
    assert needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), at_limit)
    assert not needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), over)
    ascii_limit = "a" * SKILL_MARKER_MAX_BYTES
    assert needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), ascii_limit)
    assert not needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), ascii_limit + "a")


def test_leading_whitespace_counts_toward_the_byte_limit() -> None:
    at_limit = _exact(SKILL_MARKER_MAX_BYTES, prefix=_LEADING)
    over = _exact(SKILL_MARKER_MAX_BYTES + 1, prefix=_LEADING)
    assert needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), at_limit)
    assert not needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), over)
    # strip 之后才不超限的文本也不算：判断前不 strip。
    assert _bytes(over.strip()) <= SKILL_MARKER_MAX_BYTES


def test_list_content_counts_only_a_single_text_block() -> None:
    block = {"type": "text", "text": FAKE_MARKER}
    assert needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), [block])
    big = {"type": "text", "text": _exact(SKILL_MARKER_MAX_BYTES + 1)}
    assert not needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), [big])
    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}}
    assert not needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), [block, block])
    assert not needs_verbatim_skill_result(SKILL_TOOL_NAME, _args(None), [block, image])


def test_thresholds_are_all_above_the_marker_limit() -> None:
    """长度类处理（按字符）都只动比上限更长的结果；字节数不小于字符数，所以透传结果走这些规则也逐字不变。"""
    for threshold in (
        MAX_SINGLE_TOOL_RESULT_CHARS,
        BUDGET_TRIM_MIN_CHARS,
        MICROCOMPACT_TOOL_RESULT_MAX_CHARS,
        _TOOL_OUTPUT_MAX_CHARS,
    ):
        assert threshold > SKILL_MARKER_MAX_BYTES


# --- 配对 ---------------------------------------------------------------------------------


def test_verbatim_call_ids_come_from_executed_results() -> None:
    executed = [
        (None, {"tool_call_id": "s1", "tool_name": SKILL_TOOL_NAME, "tool_input": _args(None), "output": FAKE_MARKER}),
        (None, {"tool_call_id": "s2", "tool_name": SKILL_TOOL_NAME, "tool_input": _args(SKILL_ACTION_SEARCH)}),
        (None, {"tool_call_id": "o1", "tool_name": "office", "tool_input": {}, "output": FAKE_MARKER}),
    ]
    assert verbatim_call_ids(executed) == frozenset({"s1"})


def test_history_pairs_each_result_with_the_nearest_preceding_call() -> None:
    """同一个 tool_call_id 先被 Skill、后被普通工具使用（及反过来）：每条结果按它之前最近的调用判断。"""
    skill = {"id": "dup", "name": SKILL_TOOL_NAME, "args": _args(None)}
    other = {"id": "dup", "name": "office", "args": {}}
    messages = [
        AIMessage(content="", tool_calls=[skill]),
        _tm("dup", FAKE_MARKER),
        AIMessage(content="", tool_calls=[other]),
        _tm("dup", FAKE_MARKER),
        AIMessage(content="", tool_calls=[skill]),
        _tm("dup", FAKE_MARKER),
    ]
    assert verbatim_result_indices(messages) == frozenset({1, 5})


def test_history_results_without_a_call_are_not_verbatim() -> None:
    assert verbatim_result_indices([HumanMessage(content="hi"), _tm("x", FAKE_MARKER)]) == frozenset()


# --- 长度类路径 ---------------------------------------------------------------------------


def test_budget_skips_verbatim_ids_but_trims_others() -> None:
    each = MAX_SINGLE_TOOL_RESULT_CHARS - 1
    count = MAX_TOOL_RESULTS_PER_TURN_CHARS // each + 1
    raw = [_tm("s1", FAKE_MARKER)] + [_tm(f"o{i}", "y" * each) for i in range(count)]
    budgeted = enforce_tool_result_budget(raw, frozenset({"s1"}))
    assert budgeted[0].content == FAKE_MARKER
    overrides = model_visible_overrides(raw, budgeted)
    assert overrides and "s1" not in overrides


def test_large_skill_results_follow_the_normal_rules() -> None:
    body = _big(MAX_SINGLE_TOOL_RESULT_CHARS + 1)
    executed = [(None, {"tool_call_id": "s1", "tool_name": SKILL_TOOL_NAME, "tool_input": {}, "output": body})]
    ids = verbatim_call_ids(executed)
    assert ids == frozenset()
    assert enforce_tool_result_budget([_tm("s1", body)], ids)[0].content == truncate_tool_result(body)


def test_microcompact_dehydrates_large_skill_results_and_keeps_verbatim_ones() -> None:
    body = _big(MICROCOMPACT_TOOL_RESULT_MAX_CHARS + 1)
    calls = [
        {"id": "s1", "name": SKILL_TOOL_NAME, "args": _args(SKILL_ACTION_READ_FILE)},
        {"id": "s2", "name": SKILL_TOOL_NAME, "args": _args(None)},
    ]
    old = [AIMessage(content="", tool_calls=calls), _tm("s1", body), _tm("s2", _LEADING + FAKE_MARKER)]
    filler = [HumanMessage(content=f"later {i}") for i in range(MICROCOMPACT_RECENT_PROTECTED_MESSAGES)]
    out, dehydrated = microcompact_history([*old, *filler])
    assert dehydrated == 1
    assert out[1].content != body
    assert out[2].content == _LEADING + FAKE_MARKER


def test_stream_frame_truncates_skill_results_over_the_limit_like_any_other() -> None:
    body = _big(_TOOL_OUTPUT_MAX_CHARS + 1)
    fields = tool_result_output_fields(body)
    assert fields["output"] != body and "model_content" in fields
    assert tool_result_output_fields(_LEADING + FAKE_MARKER) == {"output": _LEADING + FAKE_MARKER}


# --- 前缀与转义 ---------------------------------------------------------------------------


@pytest.mark.parametrize("action", [SKILL_ACTION_LOAD, SKILL_ACTION_READ_FILE, None])
def test_call_notices_are_not_added_to_verbatim_results(action: str | None) -> None:
    text = _LEADING + FAKE_MARKER
    assert with_call_notices(text, _NOTICE_META, SKILL_TOOL_NAME, _args(action)) == text
    assert with_unwrapped_notice(text, _NOTICE_META, SKILL_TOOL_NAME, _args(action)) == text


def test_call_notices_still_apply_to_other_skill_results() -> None:
    assert with_call_notices(FAKE_MARKER, _NOTICE_META, SKILL_TOOL_NAME, _args(SKILL_ACTION_RUN_SCRIPT)) != FAKE_MARKER
    over = _exact(SKILL_MARKER_MAX_BYTES + 1)
    assert with_call_notices(over, _NOTICE_META, SKILL_TOOL_NAME, _args(None)) != over
    assert with_call_notices(FAKE_MARKER, _NOTICE_META, "office", {}) != FAKE_MARKER


def test_escapes_and_replay_never_touch_leading_whitespace() -> None:
    text = _LEADING + FAKE_MARKER
    assert escape_rule_tags(text) == text
    assert tool_result_content(text) == text
    assert escape_tool_messages([_tm("s1", text)])[0].content == text
    assert replayed_tool_text(text, None) == text
    assert replayed_tool_text("stored", text) == text


# --- 回放 ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [_LEADING + FAKE_MARKER, _exact(SKILL_MARKER_MAX_BYTES), _exact(SKILL_MARKER_MAX_BYTES, prefix=_LEADING)],
)
def test_message_builder_replays_verbatim_results_as_one_text(body: str) -> None:
    calls = [{"id": "s1", "name": SKILL_TOOL_NAME, "args": _args(None)}]
    history = [
        HistoryItem(type="human", role="user", content="hi"),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=calls),
        HistoryItem(type="tool", role="tool", content=body, tool_call_id="s1"),
    ]
    built = _build_messages(history, "next")
    tool = next(m for m in built if isinstance(m, ToolMessage))
    assert tool.content == body and isinstance(tool.content, str)
    index = built.index(tool)
    assert verbatim_result_indices(built) == frozenset({index})
    assert not isinstance(built[index + 1], ToolMessage)
    assert messages_to_dicts([tool])[0]["content"] == body


def test_message_builder_still_truncates_large_skill_results() -> None:
    body = _big(MAX_SINGLE_TOOL_RESULT_CHARS + 1)
    calls = [{"id": "s1", "name": SKILL_TOOL_NAME, "args": _args(None)}]
    history = [
        HistoryItem(type="human", role="user", content="hi"),
        HistoryItem(type="ai", role="assistant", content="", tool_calls=calls),
        HistoryItem(type="tool", role="tool", content=body, tool_call_id="s1"),
    ]
    tools = {m.tool_call_id: m.content for m in _build_messages(history, "next") if isinstance(m, ToolMessage)}
    assert tools["s1"] == truncate_tool_result(body)
