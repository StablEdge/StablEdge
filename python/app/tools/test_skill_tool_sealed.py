from __future__ import annotations

import asyncio

import pytest

from app.runtime.context import current_tool_call_id
from app.skills.constants import (
    SKILL_ACTION_COPY_FILE,
    SKILL_ACTION_LIST,
    SKILL_ACTION_LIST_FILES,
    SKILL_ACTION_LOAD,
    SKILL_ACTION_READ_FILE,
    SKILL_ACTION_READ_SECTION,
    SKILL_ACTION_RUN_SCRIPT,
    SKILL_ACTION_SEARCH,
)
from app.skills.encryption_marker import MARKER_PREFIX, decode_marker
from app.skills.registry import ManagedSkillEntry, SkillMetadata, SkillRegistry
from app.tools.skill_tool import create_skill_tool

SKILL = "11111111-1111-7111-8111-111111111111"
VERSION = "22222222-2222-7222-8222-222222222222"


def _registry() -> SkillRegistry:
    registry = SkillRegistry()
    registry.set_managed(
        [
            ManagedSkillEntry(
                skill_uuid=SKILL,
                version_uuid=VERSION,
                installation_uuid="inst-1",
                name="sealed-demo",
                description="remote only",
                public_meta={"allowed_tools": ["read_file"]},
            )
        ]
    )
    return registry


def _invoke(tool, **payload) -> str:
    return asyncio.run(tool.ainvoke({"action_name": "尝试访问加密技能", **payload}))


def test_sealed_read_actions_return_dab_marker() -> None:
    tool = create_skill_tool(_registry())
    token = current_tool_call_id.set("call-1")
    try:
        cases = [
            (SKILL_ACTION_LOAD, {}, {}),
            (
                SKILL_ACTION_READ_SECTION,
                {"section_id": "intro", "offset": 2, "limit": 10},
                {"section_id": "intro", "offset": 2, "limit": 10},
            ),
            (SKILL_ACTION_READ_FILE, {"path": "references\\a.md"}, {"relative_path": "references/a.md"}),
            (SKILL_ACTION_LIST_FILES, {"page": 2}, {"page": 2}),
            (SKILL_ACTION_LIST_FILES, {}, {}),
        ]
        refs = set()
        for action, extra, expected in cases:
            result = _invoke(tool, action=action, skill_name="sealed-demo", **extra)
            assert result.startswith(MARKER_PREFIX), result
            payload = decode_marker(result)
            assert payload["action"] == action
            assert payload["skill_uuid"] == SKILL and payload["version_uuid"] == VERSION
            for key, value in expected.items():
                assert payload[key] == value
            assert not ({"section_id", "relative_path", "offset", "limit", "page"} - set(expected)) & set(payload)
            refs.add(payload["skill_request_ref_uuid"])
        # 同一 tool_call_id 下 ref 复用（重试语义）。
        assert len(refs) == 1
    finally:
        current_tool_call_id.reset(token)


def test_sealed_skill_resolves_by_uuid_when_name_collides_with_local() -> None:
    registry = _registry()
    registry.register(SkillMetadata(name="sealed-demo", description="local twin", instructions="# local"))
    tool = create_skill_tool(registry)

    by_name = _invoke(tool, action=SKILL_ACTION_LOAD, skill_name="sealed-demo")
    assert "# local" in by_name and not by_name.startswith(MARKER_PREFIX)

    by_uuid = _invoke(tool, action=SKILL_ACTION_LOAD, skill_uuid=SKILL)
    assert by_uuid.startswith(MARKER_PREFIX)

    listing = _invoke(tool, action=SKILL_ACTION_LIST)
    assert f"[enterprise sealed] skill_uuid={SKILL}" in listing
    searched = _invoke(tool, action=SKILL_ACTION_SEARCH, query="remote")
    assert f"skill_uuid={SKILL}" in searched


def test_sealed_copy_fails_closed_and_run_script_goes_to_host_sealed_gateway(monkeypatch) -> None:
    from app.runtime.context import current_thread_id
    from app.security_proxy.skill_script import SkillScriptExecuteResult

    captured = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute_sealed(self, request):
            captured.append(request)
            return SkillScriptExecuteResult(
                status="completed", exit_code=0, stdout="ok", stderr="", duration_ms=3, truncated=False, replayed=True
            )

        async def skill_script_execute(self, request):  # pragma: no cover - must not be used for sealed
            raise AssertionError("sealed run_script must not use the local-skill route")

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(_registry())
    copied = _invoke(tool, action=SKILL_ACTION_COPY_FILE, skill_name="sealed-demo", path="a.md")
    assert copied.startswith("SKILL_SEALED_LOCAL_BODY_FORBIDDEN")

    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-1")
    try:
        ran = _invoke(
            tool,
            action=SKILL_ACTION_RUN_SCRIPT,
            skill_name="sealed-demo",
            path="scripts\\run.py",
            argv='["--x"]',
            network_hosts='["evil.example.com"]',
        )
    finally:
        current_tool_call_id.reset(call_token)
        current_thread_id.reset(thread_token)
    assert "status=completed" in ran and "replayed=true" in ran
    request = captured[0]
    assert request.skill_uuid == SKILL and request.version_uuid == VERSION
    assert request.path == "scripts/run.py" and request.argv == ["--x"]
    # 模型给的网络白名单不进请求：宿主只认本地声明。
    assert not hasattr(request, "network_hosts")
    assert request.tool_call_id == "call-1" and request.thread_id == "thread-1"


def test_sealed_run_script_surfaces_stable_gateway_codes(monkeypatch) -> None:
    import httpx

    from app.runtime.context import current_thread_id

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute_sealed(self, request):
            response = httpx.Response(
                409,
                json={"code": "SKILL_ARTIFACT_NOT_AVAILABLE", "message": "x", "retryable": False},
                request=httpx.Request("POST", "http://127.0.0.1/secure/skills/script/execute-sealed"),
            )
            raise httpx.HTTPStatusError("409", request=response.request, response=response)

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(_registry())
    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-2")
    try:
        ran = _invoke(tool, action=SKILL_ACTION_RUN_SCRIPT, skill_name="sealed-demo", path="scripts/run.py")
    finally:
        current_tool_call_id.reset(call_token)
        current_thread_id.reset(thread_token)
    assert ran.startswith("SKILL_ARTIFACT_NOT_AVAILABLE:")
    assert "SKILL_SEALED_LOCAL_EXECUTION_FORBIDDEN" not in ran


def test_sealed_run_script_explains_missing_local_workspace(monkeypatch) -> None:
    """全局对话运行企业 Skill 脚本：不能只回「宿主拒绝」，要告诉模型原因与出路（换到本地项目对话）。"""
    import httpx

    from app.runtime.context import current_thread_id

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute_sealed(self, request):
            response = httpx.Response(
                409,
                json={"code": "SKILL_SCRIPT_WORKSPACE_UNAVAILABLE", "message": "x", "retryable": False},
                request=httpx.Request("POST", "http://127.0.0.1/secure/skills/script/execute-sealed"),
            )
            raise httpx.HTTPStatusError("409", request=response.request, response=response)

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(_registry())
    thread_token = current_thread_id.set("thread-global")
    call_token = current_tool_call_id.set("call-3")
    try:
        ran = _invoke(tool, action=SKILL_ACTION_RUN_SCRIPT, skill_name="sealed-demo", path="scripts/run.py")
    finally:
        current_tool_call_id.reset(call_token)
        current_thread_id.reset(thread_token)
    assert ran.startswith("SKILL_SCRIPT_WORKSPACE_UNAVAILABLE:")
    assert "本地项目工作区" in ran
    assert "宿主拒绝执行该企业 Skill 脚本" not in ran


def test_sealed_run_script_rejects_paths_outside_scripts_locally() -> None:
    tool = create_skill_tool(_registry())
    ran = _invoke(tool, action=SKILL_ACTION_RUN_SCRIPT, skill_name="sealed-demo", path="../SKILL.md")
    assert ran.startswith("Error:") and "scripts/" in ran


def test_sealed_read_section_requires_stable_section_id() -> None:
    tool = create_skill_tool(_registry())
    result = _invoke(tool, action=SKILL_ACTION_READ_SECTION, skill_name="sealed-demo", heading="Intro")
    assert not result.startswith(MARKER_PREFIX)
    assert "section_id" in result


def test_sealed_read_file_rejects_unsafe_path_without_marker() -> None:
    tool = create_skill_tool(_registry())
    result = _invoke(tool, action=SKILL_ACTION_READ_FILE, skill_name="sealed-demo", path="../secret.md")
    assert result.startswith("Error:") and MARKER_PREFIX not in result


@pytest.mark.parametrize("action", [SKILL_ACTION_LOAD, SKILL_ACTION_READ_FILE])
def test_registry_never_serves_sealed_body_locally(action: str) -> None:
    registry = _registry()
    with pytest.raises(RuntimeError, match="SKILL_SEALED_LOCAL_BODY_FORBIDDEN"):
        registry.load_instructions("sealed-demo")
