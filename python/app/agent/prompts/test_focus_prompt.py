from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.agent.prompts import PromptBuilder
from app.agent.prompts.focus_prompt import focus_block, focus_context
from app.agent.services.mode_policy import MODE_AGENT
from app.api.agent.contracts import FOCUS_SYSTEM_PROMPT_MAX_CHARS, FocusContext, MessageRequest
from app.api.agent.invocation import resolved_mode_signature


def test_focus_block_is_empty_outside_focus_mode() -> None:
    assert focus_block(None) == ""
    assert focus_context(None, [{"shell_id": "t", "label": "x"}], remote=True) == ""


def test_focus_block_keeps_only_the_fixed_guide() -> None:
    text = focus_block("  盯着终端，构建失败就告诉我  ")
    assert "<focus_mode>" in text
    assert "构建失败" not in text and "</focus_instructions>" not in text


def test_focus_context_carries_the_user_instructions() -> None:
    assert (
        focus_context("  盯着终端，构建失败就告诉我  ")
        == "<focus_instructions>\n盯着终端，构建失败就告诉我\n</focus_instructions>"
    )


def test_focus_context_lists_watched_terminals_before_the_instructions() -> None:
    text = focus_context(
        "出错就修",
        [
            {"shell_id": "term-1", "label": "prod-web-01 · SSH", "writable": True},
            {"shell_id": "term-2", "label": "PowerShell", "writable": False},
            {"label": "missing id"},
        ],
    )
    assert text.startswith("<focus_terminals>\n")
    assert "- prod-web-01 · SSH (shell_id=term-1, writable)" in text
    assert "- PowerShell (shell_id=term-2, read-only)" in text
    assert "missing id" not in text
    assert text.index("<focus_terminals>") < text.index("\n<focus_instructions>\n")


def test_focus_context_without_terminals_has_no_terminal_section() -> None:
    assert "<focus_terminals>" not in focus_context("x", [])


def test_focus_context_mentions_remote_delivery_only_when_bound() -> None:
    assert "<focus_remote>" not in focus_context("x")
    text = focus_context("出错就修", [], remote=True)
    assert text.index("<focus_remote>\n") < text.index("\n<focus_instructions>\n")


def test_focus_context_without_instructions_is_empty() -> None:
    assert focus_context("   ") == ""
    assert "<focus_mode>" in focus_block("   ")


@pytest.mark.asyncio
async def test_prompt_builder_keeps_user_focus_text_out_of_system() -> None:
    state = {"chat_mode": MODE_AGENT, "harness": False, "long_term_memory": ""}
    plain = await PromptBuilder().build(state, [])
    focused = await PromptBuilder().build({**state, "focus_system_prompt": "看着微信"}, [])
    assert "<focus_mode>" not in plain
    assert "<focus_mode>" in focused
    assert "看着微信" not in focused


def test_focus_signature_wins_over_harness_but_not_over_chat() -> None:
    assert resolved_mode_signature(chat_mode="agent", harness=True, task_builder=False, focus=True) == "agent:focus"
    assert resolved_mode_signature(chat_mode="chat", harness=False, task_builder=False, focus=True) == "chat"
    assert resolved_mode_signature(chat_mode="agent", harness=False, task_builder=False) == "agent:lite"


def test_focus_request_rejects_unknown_fields_and_oversized_prompts() -> None:
    base = {"thread_id": "t", "content": "hi", "model_key": "gpt-real"}
    request = MessageRequest.model_validate({**base, "focus": {"system_prompt": "x"}})
    assert request.focus == FocusContext(system_prompt="x")
    with pytest.raises(ValidationError):
        MessageRequest.model_validate({**base, "focus": {"system_prompt": "x", "targets": []}})
    with pytest.raises(ValidationError):
        FocusContext(system_prompt="x" * (FOCUS_SYSTEM_PROMPT_MAX_CHARS + 1))


def test_focus_request_accepts_terminals_but_not_unknown_terminal_fields() -> None:
    base = {"thread_id": "t", "content": "hi", "model_key": "gpt-real"}
    terminal = {"shell_id": "term-1", "label": "PowerShell", "writable": True}
    request = MessageRequest.model_validate({**base, "focus": {"terminals": [terminal]}})
    assert request.focus is not None and request.focus.terminals[0].writable is True
    assert request.focus.remote is False
    remote = MessageRequest.model_validate({**base, "focus": {"remote": True}})
    assert remote.focus is not None and remote.focus.remote is True
    with pytest.raises(ValidationError):
        MessageRequest.model_validate({**base, "focus": {"terminals": [{**terminal, "owner": "user"}]}})
    with pytest.raises(ValidationError):
        MessageRequest.model_validate({**base, "focus": {"terminals": [{"shell_id": ""}]}})
