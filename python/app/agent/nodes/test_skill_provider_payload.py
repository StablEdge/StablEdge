from __future__ import annotations

from pathlib import Path

import pytest

from app.agent.nodes.agent_node import make_agent_node
from app.agent.prompts.modes import ModePromptContext
from app.agent.prompts.modes.agent_mode import _skill_sections
from app.primitives.messages import AIMessage, HumanMessage, ToolMessage
from app.skills.loader import compute_dir_hash, parse_skill_full
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.skill_tool import SkillTool


class _CapturingBoundModel:
    def __init__(self, captured: dict[str, object]) -> None:
        self.captured = captured

    def bind(self, **_kwargs):
        return self

    async def ainvoke(self, messages):
        self.captured["messages"] = messages
        return AIMessage(content="ok")


class _CapturingModel:
    def __init__(self, captured: dict[str, object]) -> None:
        self.captured = captured

    def bind_tools(self, _tools):
        return _CapturingBoundModel(self.captured)


class _Engine:
    def __init__(self, captured: dict[str, object]) -> None:
        self.captured = captured

    async def get_model(self, _model_id):
        return _CapturingModel(self.captured)

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


class _SkillPromptBuilder:
    def __init__(self, registry: SkillRegistry) -> None:
        self.registry = registry

    async def build(self, state, _tools, model_key=None):  # noqa: ARG002
        context = ModePromptContext(
            state=state,
            tools=[],
            skill_registry=self.registry,
            build_skill_catalog=lambda _sent: "",
            engine=None,
            system_prompt_override=None,
        )
        sections, _ = _skill_sections(context)
        return "SYSTEM_BASE" + "".join(sections)


def _base_state(messages, invoked_skills=None, explicit_skills=None):
    return {
        "messages": messages,
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "explicit_skills": explicit_skills or [],
        "invoked_skills": invoked_skills or {},
        "iteration": 0,
    }


def _progressive_registry(root: Path) -> tuple[SkillRegistry, SkillMetadata]:
    skill_root = root / "progressive-demo"
    skill_root.mkdir()
    content = """---
name: progressive-demo
description: Provider payload regression fixture.
progressive:
  always:
    - safety
  resources: []
---
## Safety {#safety}
ALWAYS_SAFETY_MARKER

## Packing {#packing}
PACKING_BODY_ONLY_IN_TOOL_MESSAGE
"""
    (skill_root / "SKILL.md").write_text(content, encoding="utf-8")
    skill = parse_skill_full(content)
    assert skill is not None
    skill.source_path = str(skill_root)
    skill.dir_hash = compute_dir_hash(skill_root)
    registry = SkillRegistry()
    registry.register(skill)
    return registry, skill


@pytest.mark.asyncio
async def test_progressive_section_is_only_in_tool_message_provider_payload(tmp_path: Path) -> None:
    registry, skill = _progressive_registry(tmp_path)
    section = SkillTool(registry=registry)._run(
        action_name="读取打包章节",
        action="read_section",
        skill_name=skill.name,
        section_id="packing",
    )
    call_id = "skill-section-call"
    messages = [
        HumanMessage(content="只读取 packing"),
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "skill",
                    "args": {"action": "read_section", "skill_name": skill.name},
                    "id": call_id,
                    "type": "tool_call",
                }
            ],
        ),
        ToolMessage(content=section, tool_call_id=call_id),
    ]
    captured: dict[str, object] = {}
    node = make_agent_node(
        _Engine(captured),
        [],
        _SkillPromptBuilder(registry),
        skill_registry=registry,
    )

    await node(
        _base_state(
            messages,
            invoked_skills={
                skill.name: {
                    "skill_name": skill.name,
                    "fingerprint": skill.dir_hash,
                    "loaded_section_ids": ["packing"],
                    "last_used_at": 1.0,
                    "is_fork": False,
                }
            },
        )
    )

    provider_messages = captured["messages"]
    system = provider_messages[0].content
    assert "ALWAYS_SAFETY_MARKER" not in system
    assert "PACKING_BODY_ONLY_IN_TOOL_MESSAGE" not in system
    assert "PACKING_BODY_ONLY_IN_TOOL_MESSAGE" in provider_messages[-1].content


@pytest.mark.asyncio
async def test_legacy_skill_body_does_not_enter_provider_system_payload(tmp_path: Path) -> None:
    skill_root = tmp_path / "legacy-demo"
    skill_root.mkdir()
    (skill_root / "SKILL.md").write_text("LEGACY_FULL_BODY_MARKER", encoding="utf-8")
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="legacy-demo",
            description="Legacy fixture",
            instructions="LEGACY_FULL_BODY_MARKER",
            source_path=str(skill_root),
        )
    )
    captured: dict[str, object] = {}
    node = make_agent_node(_Engine(captured), [], _SkillPromptBuilder(registry), registry)

    await node(_base_state([HumanMessage(content="使用 legacy")], explicit_skills=["legacy-demo"]))

    assert "LEGACY_FULL_BODY_MARKER" not in captured["messages"][0].content


@pytest.mark.asyncio
async def test_fork_body_does_not_reflow_into_provider_system_payload() -> None:
    fork_marker = "FORK_PRIVATE_BODY_MARKER"
    call_id = "fork-call"
    messages = [
        HumanMessage(content="执行 fork"),
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "skill",
                    "args": {"action": "load", "skill_name": "fork-demo"},
                    "id": call_id,
                    "type": "tool_call",
                }
            ],
        ),
        ToolMessage(content=fork_marker, tool_call_id=call_id),
    ]
    registry = SkillRegistry()
    captured: dict[str, object] = {}
    node = make_agent_node(_Engine(captured), [], _SkillPromptBuilder(registry), registry)

    await node(_base_state(messages))

    provider_messages = captured["messages"]
    assert fork_marker not in provider_messages[0].content
    assert fork_marker in provider_messages[-1].content
