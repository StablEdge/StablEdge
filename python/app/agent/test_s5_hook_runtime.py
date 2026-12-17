from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.agent.graph import build_agent_graph
from app.agent.nodes.hook_finalize import make_hook_finalize_node
from app.agent.services.skill_execution_adapters import (
    PROJECT_LEARNING_REVIEW_SKILL,
)
from app.hooks.contracts import (
    ContextPatch,
    HookEvent,
    HookEventKind,
    NoOp,
)
from app.hooks.dispatcher import dispatch_hook_event
from app.hooks.events import (
    TERMINAL_REASON_COMPLETED,
    TERMINAL_REASON_MODEL_RECOVERY_FAILED,
    build_session_finalized_event,
)
from app.hooks.registry import HookManifest, HookRegistry, RegisteredHook
from app.hooks.self_improvement import create_self_improvement_hook
from app.primitives.messages import HumanMessage
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.memory_tools import MemoryTool


def _skill_registry(*, enabled: bool = True) -> SkillRegistry:
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name=PROJECT_LEARNING_REVIEW_SKILL,
            description="review",
            instructions="review instructions",
            context="fork",
            allowed_tools=["memory"],
            enabled=enabled,
        )
    )
    return registry


def _state(**updates):
    state = {
        "messages": [HumanMessage(content="错误：需要保留项目作用域。")],
        "tool_results": [],
        "iteration": 0,
        "max_iterations": 30,
        "chat_mode": "agent",
        "task_builder": False,
        "hook_finalize_attempted": False,
        "unattended": False,
        "unattended_profile": None,
        "unattended_allowed_tools": [],
    }
    state.update(updates)
    return state


@pytest.mark.asyncio
async def test_hook_registry_is_independent_and_deterministic() -> None:
    registry = HookRegistry()
    observed: list[str] = []

    def hook(hook_id: str):
        async def handler(_event):
            observed.append(hook_id)
            return (NoOp(),)

        return RegisteredHook(
            manifest=HookManifest(
                hook_id=hook_id,
                version="1",
                events=(HookEventKind.AGENT_BOOTSTRAP,),
            ),
            handler=handler,
            enabled=True,
        )

    registry.register(hook("z-last"))
    registry.register(hook("a-first"))
    await dispatch_hook_event(
        registry,
        HookEvent(kind=HookEventKind.AGENT_BOOTSTRAP, thread_id="t"),
    )
    assert observed == ["a-first", "z-last"]


@pytest.mark.asyncio
async def test_hook_disable_uninstall_reload_and_global_switch() -> None:
    registry = HookRegistry()
    called = 0

    async def handler(_event):
        nonlocal called
        called += 1
        return (NoOp(),)

    hook = RegisteredHook(
        manifest=HookManifest(
            hook_id="demo",
            version="1",
            events=(HookEventKind.AGENT_BOOTSTRAP,),
        ),
        handler=handler,
        enabled=True,
    )
    registry.register(hook)
    frozen = registry.snapshot()
    registry.toggle("demo", False)
    assert registry.for_event(HookEventKind.AGENT_BOOTSTRAP) == ()
    assert frozen[0].enabled is True

    registry.replace_all((hook,))
    registry.set_runtime_enabled(False)
    await dispatch_hook_event(
        registry,
        HookEvent(kind=HookEventKind.AGENT_BOOTSTRAP, thread_id="t"),
    )
    assert called == 0

    registry.set_runtime_enabled(True)
    registry.unregister("demo")
    assert registry.list_all() == ()


@pytest.mark.asyncio
async def test_hook_failure_is_isolated_from_following_handler() -> None:
    registry = HookRegistry()

    async def failed(_event):
        raise RuntimeError("boom")

    async def healthy(_event):
        return (ContextPatch(content="ok"),)

    for hook_id, handler in (("a-failed", failed), ("b-healthy", healthy)):
        registry.register(
            RegisteredHook(
                manifest=HookManifest(
                    hook_id=hook_id,
                    version="1",
                    events=(HookEventKind.AGENT_BOOTSTRAP,),
                ),
                handler=handler,
                enabled=True,
            )
        )

    result = await dispatch_hook_event(
        registry,
        HookEvent(kind=HookEventKind.AGENT_BOOTSTRAP, thread_id="t"),
    )
    assert [run.result_code for run in result.runs] == [
        "failed_closed",
        "completed",
    ]
    assert result.context_patches[0].content == "ok"


def test_hook_manifest_rejects_permissions_and_invalid_fingerprint() -> None:
    with pytest.raises(ValueError, match="fingerprint"):
        HookManifest(
            hook_id="demo",
            version="1",
            events=(HookEventKind.AGENT_BOOTSTRAP,),
            fingerprint="bad",
        )
    with pytest.raises(ValueError, match="no permissions"):
        HookManifest(
            hook_id="demo",
            version="1",
            events=(HookEventKind.AGENT_BOOTSTRAP,),
            permissions=("network",),
        )


@pytest.mark.asyncio
async def test_self_improvement_bootstrap_returns_context_patch() -> None:
    hook = create_self_improvement_hook()
    results = await hook.handler(HookEvent(kind=HookEventKind.AGENT_BOOTSTRAP, thread_id="t"))
    assert isinstance(results[0], ContextPatch)
    assert "任何 Memory 或规则写入仍需经过现有审批" in results[0].content


def test_session_event_is_bounded_and_host_derived() -> None:
    event = build_session_finalized_event(
        _state(
            recoverable_model_failure=True,
            tool_results=[
                {
                    "tool_name": "terminal",
                    "output": "x" * 5000,
                    "success": False,
                }
            ],
        ),
        "thread-a",
    )
    assert event.terminal_reason == TERMINAL_REASON_MODEL_RECOVERY_FAILED
    assert event.thread_id == "thread-a"
    assert len(event.tool_results[0].output) == 1000


@pytest.mark.asyncio
async def test_stale_correction_from_prior_turn_is_not_reused() -> None:
    runner = AsyncMock()
    node = make_hook_finalize_node(runner, _skill_registry())
    result = await node(
        _state(
            messages=[
                HumanMessage(content="错误：旧轮次纠正。"),
                HumanMessage(content="继续当前任务。"),
            ],
            recoverable_model_failure=True,
        ),
        {},
    )
    assert result["hook_finalize_result"] == "no_evidence"
    runner.assert_not_awaited()


@pytest.mark.asyncio
async def test_finalize_dispatches_candidate_to_review_service() -> None:
    runner = AsyncMock(return_value="done")
    node = make_hook_finalize_node(runner, _skill_registry())
    result = await node(
        _state(recoverable_model_failure=True),
        {"metadata": {"thread_id": "thread-a"}},
    )

    assert result["hook_finalize_attempted"] is True
    assert result["hook_finalize_reason"] == TERMINAL_REASON_MODEL_RECOVERY_FAILED
    assert result["hook_finalize_result"] == "completed"
    assert result["hook_run_records"][0]["hook_id"] == "self-improvement"
    assert runner.await_args.args[0] == PROJECT_LEARNING_REVIEW_SKILL
    assert runner.await_args.args[3]["metadata"]["parent_thread_id"] == "thread-a"


@pytest.mark.asyncio
async def test_normal_completion_collects_but_does_not_run_review() -> None:
    runner = AsyncMock()
    node = make_hook_finalize_node(runner, _skill_registry())
    result = await node(_state(), {})
    assert result["hook_finalize_reason"] == TERMINAL_REASON_COMPLETED
    assert result["hook_finalize_result"] == "not_triggered"
    runner.assert_not_awaited()


@pytest.mark.asyncio
async def test_finalize_fails_closed_and_does_not_reenter() -> None:
    runner = AsyncMock(side_effect=RuntimeError("fork failed"))
    node = make_hook_finalize_node(runner, _skill_registry())
    first = await node(_state(recoverable_model_failure=True), {})
    second = await node(
        _state(**first, recoverable_model_failure=True),
        {},
    )
    assert first["hook_finalize_result"] == "failed_closed"
    assert second["hook_finalize_result"] == "skipped_already_attempted"
    runner.assert_awaited_once()


@pytest.mark.asyncio
async def test_cancellation_propagates() -> None:
    entered = asyncio.Event()

    async def runner(*_args):
        entered.set()
        await asyncio.Event().wait()

    node = make_hook_finalize_node(runner, _skill_registry())
    task = asyncio.create_task(node(_state(recoverable_model_failure=True), {}))
    await entered.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


def test_only_primary_graph_contains_generic_hook_finalize() -> None:
    primary = build_agent_graph(
        MagicMock(),
        [MemoryTool()],
        skill_registry=_skill_registry(),
    ).node_names
    fork = build_agent_graph(
        MagicMock(),
        [MemoryTool()],
        skill_registry=_skill_registry(),
        system_prompt_override="fork",
    ).node_names
    assert "hook_finalize" in primary
    assert "learning_review" not in primary
    assert "hook_finalize" not in fork
