"""<current_model>：只用 profile 的显示名与上下文窗口在本地拼，缺哪项省哪项。"""

from __future__ import annotations

import pytest

from app.agent.prompts import PromptBuilder
from app.agent.prompts.current_model import current_model_block


def test_name_and_window_render_on_one_line() -> None:
    block = current_model_block({"display_name": "DeepSeek V4.1 Flash", "context_window": 1_000_000})
    assert block == (
        "<current_model>\nModel: DeepSeek V4.1 Flash. Context window: about 1,000,000 tokens.\n</current_model>"
    )


def test_window_falls_back_to_capabilities() -> None:
    block = current_model_block({"display_name": "M", "capabilities": {"context_window_tokens": 200000}})
    assert "Context window: about 200,000 tokens." in block


def test_missing_window_is_omitted() -> None:
    assert current_model_block({"display_name": "M"}) == "<current_model>\nModel: M.\n</current_model>"


def test_missing_name_is_omitted() -> None:
    block = current_model_block({"context_window": 128000})
    assert block == "<current_model>\nContext window: about 128,000 tokens.\n</current_model>"


@pytest.mark.parametrize(
    "profile",
    [None, {}, {"display_name": "  "}, {"context_window": 0}, {"context_window": True}, {"context_window": "1"}],
)
def test_nothing_usable_yields_empty(profile: dict | None) -> None:
    assert current_model_block(profile) == ""


def test_profile_system_prompt_is_ignored() -> None:
    block = current_model_block({"display_name": "M", "system_prompt": "能力：支持图片"})
    assert "能力" not in block


class _Engine:
    async def get_agent_system_prompt(self, agent_name: str = "desktop") -> str:
        return ""

    async def get_model_profile(self, model_key: str) -> dict:
        return {"display_name": "Test Model", "context_window": 64000, "system_prompt": "旧能力摘要"}


@pytest.mark.asyncio
async def test_builder_appends_current_model_block() -> None:
    text = await PromptBuilder(engine=_Engine()).build({"chat_mode": "agent", "long_term_memory": ""}, [], "m")
    assert "<current_model>\nModel: Test Model. Context window: about 64,000 tokens.\n</current_model>" in text
    assert "旧能力摘要" not in text
    assert "当前模型特性" not in text
