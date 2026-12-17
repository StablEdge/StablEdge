"""团队管线：只拼可复用的规则段，单 agent 段落不进团队。"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from app.agent.prompts.core import SUBAGENT_GUIDE
from app.agent.prompts.file_rules import get_file_rules, get_read_rules
from app.agent.prompts.modes import ModePromptContext, _resolve_pipeline, build_mode_sections
from app.agent.prompts.modes.agent_mode import LITE_TODO_BASE_GUIDE, OFFICE_VERSION_GUIDE
from app.agent.prompts.web_research_rules import get_web_research_rules
from app.agent.team import prompt_pipeline
from app.agent.team.constants import PIPELINE_TEAM
from app.agent.team.workspace_notes import LEAD_NOTE
from app.config import config


@pytest.fixture(autouse=True)
def _stub_runtime(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _scope() -> dict:
        return {}

    async def _hint() -> str:
        return "<scope/>"

    async def _runtime() -> str:
        return "<runtime/>"

    monkeypatch.setattr(prompt_pipeline, "get_cached_scope", _scope)
    monkeypatch.setattr(prompt_pipeline, "get_scope_hint", _hint)
    monkeypatch.setattr(prompt_pipeline, "get_runtime_hint_async", _runtime)


def _ctx(state: dict, tools: list[str], *, override: str | None = "身份", pipeline: str | None = None):
    return ModePromptContext(
        state=state,  # type: ignore[arg-type]
        tools=[SimpleNamespace(name=name) for name in tools],  # type: ignore[misc]
        skill_registry=None,
        build_skill_catalog=lambda _sent: "",
        engine=None,
        system_prompt_override=override,
        pipeline_override=pipeline,
    )


def _lead_state(capability: str) -> dict:
    return {"team": {"members": [{"id": "m1"}], "lead": {"capability": capability}}}


def _body(ctx: ModePromptContext) -> str:
    sections, _ = asyncio.run(build_mode_sections("agent", ctx))
    return "".join(sections)


def test_lead_turn_and_members_use_team_pipeline_ordinary_turns_do_not() -> None:
    assert _resolve_pipeline("agent", _ctx(_lead_state("readonly"), [])) == PIPELINE_TEAM
    assert _resolve_pipeline("agent", _ctx({}, [], pipeline=PIPELINE_TEAM)) == PIPELINE_TEAM
    assert _resolve_pipeline("agent", _ctx({}, [], override=None)) == "agent"


def test_lead_skips_single_agent_sections() -> None:
    body = _body(_ctx(_lead_state("readonly"), ["text_file", "todo_write", "subagent_tool", "team_member"]))
    assert SUBAGENT_GUIDE not in body
    assert LITE_TODO_BASE_GUIDE not in body
    assert get_read_rules() in body
    assert body.endswith("<scope/><runtime/>")


def test_operable_member_gets_write_rules_and_tool_specific_guides() -> None:
    state = {"subagent_capability": "operable"}
    body = _body(_ctx(state, ["text_file", "terminal", "web_search", "office"], pipeline=PIPELINE_TEAM))
    assert get_file_rules(conversations_dir=config.conversations_dir) in body
    assert get_web_research_rules() in body
    assert OFFICE_VERSION_GUIDE in body


def test_lead_hears_about_a_project_switch_only_on_that_turn() -> None:
    changed = _lead_state("readonly")
    changed["team"]["workspace_changed"] = True
    assert "<scope/>" + LEAD_NOTE + "<runtime/>" in _body(_ctx(changed, []))
    assert LEAD_NOTE not in _body(_ctx(_lead_state("readonly"), []))
    assert LEAD_NOTE not in _body(_ctx({"subagent_capability": "readonly"}, [], pipeline=PIPELINE_TEAM))


def test_readonly_member_gets_read_rules_only() -> None:
    body = _body(_ctx({"subagent_capability": "readonly"}, ["text_file"], pipeline=PIPELINE_TEAM))
    assert get_read_rules() in body
    assert get_web_research_rules() not in body
    assert OFFICE_VERSION_GUIDE not in body
