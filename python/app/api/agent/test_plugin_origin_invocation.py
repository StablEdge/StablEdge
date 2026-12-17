"""插件来源轮次（Q459）在 `prepare_invocation` 里的两处约定。

1. 调用点：即便请求绕过了 422 校验（`model_construct`），传给 `resolve_harness` 的编排请求也是 False。
2. Skill 声明的工具清单只起限制作用、从不放宽审批，所以插件来源的轮次照常带上它，与不带来源时一致。

`prepare_invocation` 的外部依赖（宿主读写、规则、记忆、提示词分段）全部替换成占位实现，只看这两处输出。
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from app.agent.context.cache_boundary_read import HostCacheBoundary
from app.api.agent import invocation
from app.api.agent.contracts import MessageRequest
from app.api.agent.plugin_origin import SURFACE_KIND_PAGE, PluginOrigin

MODEL_PLACEHOLDER = "model-placeholder"
EXPLICIT_SKILL = "skill-placeholder-explicit"
RUNTIME_SKILL = "skill-placeholder-runtime"
UNDECLARED_SKILL = "skill-placeholder-undeclared"
EXPLICIT_SKILL_TOOL = "tool-placeholder-explicit"
RUNTIME_SKILL_TOOL = "tool-placeholder-runtime"
SKILL_TOOLS: dict[str, list[str] | None] = {
    EXPLICIT_SKILL: [EXPLICIT_SKILL_TOOL],
    RUNTIME_SKILL: [RUNTIME_SKILL_TOOL],
    UNDECLARED_SKILL: None,
}
ORIGIN = PluginOrigin(
    plugin_id="plugin-placeholder",
    instance_id="instance-placeholder",
    run_id="run-placeholder",
    surface_kind=SURFACE_KIND_PAGE,
)
PROJECT_INSTRUCTIONS: dict[str, Any] = {
    "content": "",
    "source_path": "",
    "source_kind": "none",
    "index": [],
    "index_revision": "",
    "index_complete": True,
}


class _FakeSkillRegistry:
    def get(self, name: str) -> SimpleNamespace | None:
        if name not in SKILL_TOOLS:
            return None
        return SimpleNamespace(allowed_tools=SKILL_TOOLS[name])


class _FakeHookBus:
    async def emit(self, _event: object) -> SimpleNamespace:
        return SimpleNamespace(context_patches=[], runs=[], patches_by_hook={})


async def _async_value(value: Any) -> Any:
    return value


def _returning(value: Any) -> Any:
    def _sync(*_args: Any, **_kwargs: Any) -> Any:
        return value

    return _sync


def _async_returning(value: Any) -> Any:
    def _async(*_args: Any, **_kwargs: Any) -> Any:
        return _async_value(value)

    return _async


@pytest.fixture
def harness_requests(monkeypatch: pytest.MonkeyPatch) -> list[bool | None]:
    """替换掉 prepare_invocation 的外部依赖，并记录每次传给 resolve_harness 的编排请求。"""
    recorded: list[bool | None] = []

    def _spy_resolve_harness(harness_requested: bool | None, _mode: str | None, **_kwargs: Any) -> bool:
        recorded.append(harness_requested)
        return bool(harness_requested)

    replacements: dict[str, Any] = {
        "permission_manager": SimpleNamespace(start_turn=_returning(None)),
        "forget_unpersisted": _returning(None),
        "RustSecurityProxy": _returning(None),
        "read_host_cache_boundary": _async_returning(HostCacheBoundary(epoch=1)),
        "_build_model_config": _returning({invocation.SLOT_AGENT: MODEL_PLACEHOLDER}),
        "slot_model": _returning(MODEL_PLACEHOLDER),
        "load_project_instructions_or_skip": _async_returning((PROJECT_INSTRUCTIONS, None)),
        "project_instruction_bundle_fingerprint": _returning(""),
        "project_instruction_scope_bundle": _returning(""),
        "get_shared_hook_event_bus": _returning(_FakeHookBus()),
        "build_bootstrap_event": _returning(None),
        "_resolve_confirmed_plan": _returning(None),
        "resolve_model_vision_support": _async_returning((False, None)),
        "_resolve_image_support": _async_returning((None, "")),
        "load_long_term_memory": _async_returning(SimpleNamespace(thread=None, full="", deep="")),
        "create_scope_snapshot": _async_returning(({}, "", False)),
        "resolve_harness": _spy_resolve_harness,
        "_continuing_cycle": _async_returning(None),
        "get_shared_registry": _returning(_FakeSkillRegistry()),
        "validate_skill_runtime": _returning({RUNTIME_SKILL: {}}),
        "subagent_catalog_text": _async_returning(""),
        "snapshot_head_values": _returning({}),
        "history_skills": _returning([]),
        "share_head_ctx": _returning({}),
        "turn_providers": _returning([]),
        "compute_values": _async_returning({}),
        "snapshot_baseline": _returning({}),
        "decide_turn_head": _returning((None, None)),
        "_legacy_user_content": _returning(""),
        "_build_messages": _returning([]),
        "turn_head_values": _returning({}),
        "reset_failover_fields": _returning({}),
        "seeded_state": _returning({}),
    }
    for name, replacement in replacements.items():
        monkeypatch.setattr(invocation, name, replacement)
    return recorded


def _request(*, plugin_origin: PluginOrigin | None, **fields: Any) -> MessageRequest:
    # model_construct 绕过 422 校验：模拟上游漏判，验证调用点这一层自己也把编排压成 False。
    return MessageRequest.model_construct(
        thread_id="thread-placeholder",
        content="placeholder-body-text",
        model_key=MODEL_PLACEHOLDER,
        plugin_origin=plugin_origin,
        **fields,
    )


@pytest.mark.asyncio
async def test_origin_turn_never_requests_harness_even_without_validation(
    harness_requests: list[bool | None],
) -> None:
    prepared = await invocation.prepare_invocation(_request(plugin_origin=ORIGIN, harness=True))

    assert harness_requests == [False]
    assert prepared.initial_state["harness"] is False


@pytest.mark.asyncio
async def test_harness_request_without_origin_is_passed_through(harness_requests: list[bool | None]) -> None:
    prepared = await invocation.prepare_invocation(_request(plugin_origin=None, harness=True))

    assert harness_requests == [True]
    assert prepared.initial_state["harness"] is True


@pytest.mark.asyncio
async def test_origin_turn_keeps_skill_tool_restrictions(harness_requests: list[bool | None]) -> None:
    skills = [EXPLICIT_SKILL, UNDECLARED_SKILL]
    expected = sorted([EXPLICIT_SKILL_TOOL, RUNTIME_SKILL_TOOL])

    with_origin = await invocation.prepare_invocation(_request(plugin_origin=ORIGIN, explicit_skills=skills))
    without_origin = await invocation.prepare_invocation(_request(plugin_origin=None, explicit_skills=skills))

    for prepared in (with_origin, without_origin):
        assert prepared.initial_state["skill_allowed_tools"] == expected
        assert prepared.initial_state["turn_skill_allowed_tools"] == expected
    assert harness_requests == [False, False]
