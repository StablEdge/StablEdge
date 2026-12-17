from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from pydantic import ValidationError

from app.agent.graph import (
    _fork_tools_for_skill,
    _make_fork_runner,
)
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.review_evidence import ReviewEvidence, build_review_evidence
from app.agent.services.skill_execution_adapters import (
    PROJECT_LEARNING_REVIEW_SKILL,
)
from app.agent.services.tool_permissions import ApprovalOutcome
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.messages import AIMessage, HumanMessage
from app.primitives.tools import StructuredTool
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.memory_tools import MemoryTool
from app.tools.skill_tool import SkillTool


def _tool(name: str) -> StructuredTool:
    return StructuredTool.from_function(
        func=lambda: "ok",
        name=name,
        description=f"{name} test tool",
    )


def _project_registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name=PROJECT_LEARNING_REVIEW_SKILL,
            description="review",
            instructions="review instructions",
            context="fork",
            allowed_tools=["memory"],
        )
    )
    return registry


def _schema_actions(tool: StructuredTool) -> set[str]:
    schema = convert_to_tool_schema(tool)["function"]["parameters"]
    branches = schema.get("oneOf") or schema.get("anyOf") or []
    return {
        str(branch["properties"]["action"]["const"])
        for branch in branches
        if isinstance(branch, dict) and "const" in branch.get("properties", {}).get("action", {})
    }


def test_project_review_gets_only_independent_action_constrained_memory() -> None:
    original_memory = MemoryTool()
    source = (
        original_memory,
        _tool("text_file"),
        _tool("terminal"),
        _tool("plugin_workspace"),
        _tool("subagent_tool"),
        _tool("skill"),
    )

    selected = _fork_tools_for_skill(
        PROJECT_LEARNING_REVIEW_SKILL,
        source,
        _project_registry(),
    )

    assert isinstance(selected, tuple)
    assert [tool.name for tool in selected] == ["memory"]
    assert selected[0] is not original_memory
    assert _schema_actions(selected[0]) == {
        "read",
        "search",
        "get",
        "append",
        "update",
        "forget",
    }


def test_each_fork_gets_distinct_immutable_tool_collection_and_no_nested_skill() -> None:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="demo",
            description="demo",
            context="fork",
            allowed_tools=["calculator", "skill"],
        )
    )
    source = (_tool("calculator"), _tool("skill"))

    first = _fork_tools_for_skill("demo", source, registry)
    second = _fork_tools_for_skill("demo", source, registry)

    assert isinstance(first, tuple)
    assert [tool.name for tool in first] == ["calculator"]
    assert [tool.name for tool in second] == ["calculator"]
    assert first[0] is not second[0]
    assert first[0] is not source[0]


def test_review_evidence_is_bounded_and_rejects_unknown_host_fields() -> None:
    evidence = ReviewEvidence(user_corrections=(" use project scope ",))
    assert evidence.user_corrections == ("use project scope",)

    with pytest.raises(ValidationError):
        ReviewEvidence(user_corrections=("x" * 1001,))
    with pytest.raises(ValidationError):
        ReviewEvidence.model_validate({"user_corrections": ["ok"], "model_claim": "trusted"})
    with pytest.raises(ValidationError):
        ReviewEvidence()


def test_host_evidence_builder_uses_corrections_repeated_failures_and_verified_results() -> None:
    evidence = build_review_evidence(
        [HumanMessage(content="不对，项目记忆必须按 thread 隔离。")],
        [
            {
                "tool_name": "terminal",
                "output": "command failed 42",
                "success": False,
            },
            {
                "tool_name": "terminal",
                "output": "command failed 43",
                "success": False,
            },
            {
                "tool_name": "pytest",
                "output": "27 passed",
                "success": True,
            },
        ],
    )
    assert evidence is not None
    assert evidence.user_corrections == ("不对，项目记忆必须按 thread 隔离。",)
    assert evidence.repeated_failures[0].startswith("terminal repeated 2 times")
    assert evidence.verified_outcomes == ("pytest: 27 passed",)


@pytest.mark.asyncio
async def test_tool_node_supplies_host_evidence_to_project_review_fork() -> None:
    observed: dict[str, object] = {}
    registry = _project_registry()
    skill_tool = SkillTool(registry=registry)

    async def runner(skill_name, body, evidence, config):
        observed.update(
            skill_name=skill_name,
            body=body,
            evidence=evidence,
            config=config,
        )
        return "reviewed"

    skill_tool.set_fork_runner(runner)
    node = make_tool_node([skill_tool], skill_registry=registry)
    with patch(
        "app.agent.nodes.tool_confirm.permission_manager.request_approval_outcome",
        new=AsyncMock(return_value=ApprovalOutcome.APPROVED),
    ):
        result = await node(
            {
                "messages": [
                    HumanMessage(content="错误：这里必须使用项目作用域。"),
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "id": "call-review",
                                "name": "skill",
                                "args": {
                                    "action": "load",
                                    "skill_name": PROJECT_LEARNING_REVIEW_SKILL,
                                    "action_name": "复盘项目经验",
                                },
                            }
                        ],
                    ),
                ],
                "tool_results": [],
            },
            {"metadata": {"thread_id": "parent-thread"}},
        )

    evidence = observed["evidence"]
    assert isinstance(evidence, ReviewEvidence)
    assert evidence.user_corrections == ("错误：这里必须使用项目作用域。",)
    assert "reviewed" in result["messages"][0].content


@pytest.mark.asyncio
async def test_project_review_requires_host_evidence_and_passes_only_bounded_payload() -> None:
    observed: dict[str, object] = {}

    async def fake_run_inline(_graph, state, *, config):
        observed["state"] = state
        observed["config"] = config
        return {"messages": [AIMessage(content="done")]}

    runner = _make_fork_runner(
        MagicMock(),
        [MemoryTool(), _tool("terminal"), _tool("skill")],
        _project_registry(),
    )
    with pytest.raises(ValueError, match="host-supplied execution context"):
        await runner(PROJECT_LEARNING_REVIEW_SKILL, "body")

    evidence = ReviewEvidence(repeated_failures=("same command failed twice",))
    with (
        patch("app.agent.graph.build_agent_graph", return_value=object()) as build,
        patch("app.agent.graph.run_inline", new=fake_run_inline),
    ):
        result = await runner(
            PROJECT_LEARNING_REVIEW_SKILL,
            "body",
            evidence,
            {
                "metadata": {
                    "thread_id": "parent-thread",
                    "unattended": True,
                    "unattended_profile": "full",
                    "unattended_allowed_tools": ["memory"],
                }
            },
        )

    assert result == "done"
    child_tools = build.call_args.args[1]
    assert [tool.name for tool in child_tools] == ["memory"]
    assert observed["config"]["metadata"]["parent_thread_id"] == "parent-thread"
    assert observed["state"]["unattended"] is True
    assert observed["state"]["unattended_profile"] == "full"
    assert observed["state"]["unattended_allowed_tools"] == ["memory"]
    prompt = observed["state"]["messages"][0].content
    assert "Host-verified review evidence" in prompt
    assert "same command failed twice" in prompt
