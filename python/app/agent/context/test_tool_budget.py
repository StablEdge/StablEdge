"""工具结果预算：模型可见正文的差异提取与回放兜底（Definition 收尾 R1）。"""

from __future__ import annotations

from app.agent.context.tool_budget import (
    MAX_SINGLE_TOOL_RESULT_CHARS,
    MAX_TOOL_RESULTS_PER_TURN_CHARS,
    enforce_tool_result_budget,
    model_visible_overrides,
    replayed_tool_text,
    truncate_tool_result,
)
from app.primitives.messages import ToolMessage


def _tm(call_id: str, size: int, fill: str = "x") -> ToolMessage:
    return ToolMessage(content=fill * size, tool_call_id=call_id)


def test_small_results_have_no_override() -> None:
    raw = [_tm("a", 10), _tm("b", 2_000)]
    assert model_visible_overrides(raw, enforce_tool_result_budget(raw)) == {}


def test_single_truncation_is_reported_with_the_truncated_text() -> None:
    raw = [_tm("small", 10), _tm("big", MAX_SINGLE_TOOL_RESULT_CHARS + 1)]
    budgeted = enforce_tool_result_budget(raw)
    overrides = model_visible_overrides(raw, budgeted)
    assert list(overrides) == ["big"]
    assert overrides["big"] == budgeted[1].content == truncate_tool_result(str(raw[1].content))


def test_batch_budget_trim_is_reported_even_below_the_single_limit() -> None:
    each = MAX_SINGLE_TOOL_RESULT_CHARS - 1
    count = MAX_TOOL_RESULTS_PER_TURN_CHARS // each + 1
    raw = [_tm(f"c{i}", each, fill=chr(ord("a") + i)) for i in range(count)]
    budgeted = enforce_tool_result_budget(raw)
    overrides = model_visible_overrides(raw, budgeted)
    assert overrides, "总预算超了必须至少裁一条"
    for call_id, text in overrides.items():
        assert "(budget)" in text
        assert len(text) < each
        assert next(m.content for m in budgeted if m.tool_call_id == call_id) == text


def test_non_string_content_is_never_reported() -> None:
    raw = [ToolMessage(content=[{"type": "text", "text": "x"}], tool_call_id="blocks")]
    assert model_visible_overrides(raw, enforce_tool_result_budget(raw)) == {}


def test_replay_prefers_model_content_and_falls_back_to_single_truncation() -> None:
    stored = "y" * (MAX_SINGLE_TOOL_RESULT_CHARS + 500)
    assert replayed_tool_text(stored, "模型看到的") == "模型看到的"
    assert replayed_tool_text(stored, None) == truncate_tool_result(stored)
    assert replayed_tool_text(stored, "") == truncate_tool_result(stored)
    assert replayed_tool_text("short", None) == "short"
