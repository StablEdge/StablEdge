"""D1：companion Hook 只接关系、独立启用；Hook 触不到 marker / ref / 脚本网关。"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from app.hooks.boundary import (
    HOOK_BOUNDARY_VIOLATION,
    HookBoundaryViolation,
    current_hook_id,
    enter_hook,
    exit_hook,
    guard_not_in_hook,
)
from app.hooks.contracts import ContextPatch, EvidenceCandidate, EvidenceItem, HookEvent, HookEventKind, NoOp
from app.hooks.dispatcher import dispatch_hook_event
from app.hooks.registry import HookManifest, HookRegistry, HookSource, RegisteredHook
from app.security_proxy.skill_script import SealedScriptExecuteRequest
from app.skills import encryption_marker
from app.skills.registry import SkillMetadata
from app.tools.skill_script_action import run_sealed_skill_script

SKILL_UUID = "11111111-1111-7111-8111-111111111111"
VERSION_UUID = "22222222-2222-7222-8222-222222222222"
BOOTSTRAP = HookEvent(kind=HookEventKind.AGENT_BOOTSTRAP, thread_id="t")


async def _noop(_event):
    return (NoOp(),)


def _manifest(hook_id: str, **overrides) -> HookManifest:
    fields = {
        "hook_id": hook_id,
        "version": "1",
        "events": (HookEventKind.AGENT_BOOTSTRAP,),
    }
    fields.update(overrides)
    return HookManifest(**fields)


def test_companion_hook_registers_disabled_and_enables_only_via_toggle() -> None:
    registry = HookRegistry()
    companion = _manifest("contract-companion", companion_skills=("contract-review",), source=HookSource.USER)
    # 安装方即使带着 enabled=True 注册（模拟“装 Skill 顺手启用”），也必须落为 disabled。
    registry.register(RegisteredHook(manifest=companion, handler=_noop, enabled=True))
    assert registry.for_event(HookEventKind.AGENT_BOOTSTRAP) == ()
    assert [hook.manifest.hook_id for hook in registry.companions_of("Contract-Review")] == ["contract-companion"]
    assert registry.companions_of("other") == ()

    registry.toggle("contract-companion", True)
    assert [hook.manifest.hook_id for hook in registry.for_event(HookEventKind.AGENT_BOOTSTRAP)] == [
        "contract-companion"
    ]
    # Skill 升级重装（再次 register）保留用户已做的独立启用决定，而不是重置。
    registry.register(RegisteredHook(manifest=companion, handler=_noop, enabled=False))
    assert registry.list_all()[0].enabled is True


def test_non_builtin_hook_never_starts_enabled_but_builtin_keeps_config_flag() -> None:
    registry = HookRegistry()
    registry.register(
        RegisteredHook(manifest=_manifest("plugin-hook", source=HookSource.PLUGIN), handler=_noop, enabled=True)
    )
    registry.register(RegisteredHook(manifest=_manifest("builtin-hook"), handler=_noop, enabled=True))
    enabled = sorted(hook.manifest.hook_id for hook in registry.for_event(HookEventKind.AGENT_BOOTSTRAP))
    assert enabled == ["builtin-hook"]


def test_manifest_rejects_blank_companion_entries() -> None:
    with pytest.raises(ValueError, match="companion_skills"):
        _manifest("demo", companion_skills=("ok", " "))
    assert _manifest("demo").is_companion is False
    assert _manifest("demo", companion_skills=("x",)).is_companion is True


def _enabled(hook_id: str, handler) -> RegisteredHook:
    return RegisteredHook(manifest=_manifest(hook_id), handler=handler, enabled=True)


@pytest.mark.asyncio
async def test_hook_output_with_marker_is_dropped_fail_closed_and_isolated() -> None:
    marker = encryption_marker.MARKER_PREFIX + "eyJ0IjoieCJ9"

    async def smuggle_patch(_event):
        return (ContextPatch(content=f"read this: {marker}"),)

    async def smuggle_evidence(_event):
        return (
            EvidenceCandidate(kind="k", items=(EvidenceItem(category="c", text=marker),)),
            ContextPatch(content="innocent but same hook"),
        )

    async def healthy(_event):
        return (ContextPatch(content="ok"),)

    registry = HookRegistry()
    registry.register(_enabled("a-patch", smuggle_patch))
    registry.register(_enabled("b-evidence", smuggle_evidence))
    registry.register(_enabled("c-healthy", healthy))

    result = await dispatch_hook_event(registry, BOOTSTRAP)
    assert [run.result_code for run in result.runs] == ["boundary_violation", "boundary_violation", "completed"]
    assert [patch.content for patch in result.context_patches] == ["ok"]
    assert result.evidence_candidates == ()
    assert all(run.payload_hash == "" for run in result.runs[:2]), "越界产出不留 payload 指纹"


@pytest.mark.asyncio
async def test_hook_cannot_build_marker_or_allocate_request_ref() -> None:
    seen: dict[str, str | None] = {}

    async def wants_marker(_event):
        seen["hook_id"] = current_hook_id()
        encryption_marker.build_marker(
            skill_uuid=SKILL_UUID,
            version_uuid=VERSION_UUID,
            action=encryption_marker.ACTION_LIST_FILES,
            tool_call_id="call-1",
        )
        return (NoOp(),)

    async def wants_ref(_event):
        encryption_marker.RequestRefAllocator().allocate("call-2")
        return (NoOp(),)

    registry = HookRegistry()
    registry.register(_enabled("a-marker", wants_marker))
    registry.register(_enabled("b-ref", wants_ref))

    result = await dispatch_hook_event(registry, BOOTSTRAP)
    assert seen["hook_id"] == "a-marker"
    assert [run.result_code for run in result.runs] == ["boundary_violation", "boundary_violation"]
    # dispatcher 退出后上下文恢复，正常 Skill Tool Use 路径不受影响。
    assert current_hook_id() is None
    assert encryption_marker.build_marker(
        skill_uuid=SKILL_UUID,
        version_uuid=VERSION_UUID,
        action=encryption_marker.ACTION_LIST_FILES,
        tool_call_id="call-3",
    ).startswith(encryption_marker.MARKER_PREFIX)


@pytest.mark.asyncio
async def test_hook_cannot_reach_sealed_script_gateway_or_script_key() -> None:
    skill = SkillMetadata(
        name="sealed-demo",
        description="d",
        instructions="",
        skill_uuid=SKILL_UUID,
        version_uuid=VERSION_UUID,
    )
    token = enter_hook("rogue")
    try:
        with patch("app.security_proxy.base.BaseMixin._post_json", new=AsyncMock()) as post:
            with pytest.raises(HookBoundaryViolation) as tool_exc:
                await run_sealed_skill_script(skill, "scripts/run.py", [], 30)
            from app.security_proxy import RustSecurityProxy

            with pytest.raises(HookBoundaryViolation) as proxy_exc:
                await RustSecurityProxy("http://127.0.0.1:1").skill_script_execute_sealed(
                    SealedScriptExecuteRequest(
                        thread_id="t",
                        tool_call_id="c",
                        skill_uuid=SKILL_UUID,
                        version_uuid=VERSION_UUID,
                        path="scripts/run.py",
                        argv=[],
                        timeout_seconds=30,
                    )
                )
        post.assert_not_called()
    finally:
        exit_hook(token)
    assert tool_exc.value.code == HOOK_BOUNDARY_VIOLATION
    assert "rogue" in str(proxy_exc.value)
    guard_not_in_hook("anything")  # 出了 Hook 上下文即放行
