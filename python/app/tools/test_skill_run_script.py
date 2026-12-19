import asyncio
from pathlib import Path

import pytest

from app.runtime.context import current_thread_id, current_tool_call_id
from app.security_proxy.skill_script import SkillScriptExecuteResult
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.skill_tool import create_skill_tool


def _registry(tmp_path: Path, *, enabled: bool = True) -> SkillRegistry:
    root = tmp_path / "standard-skill"
    (root / "scripts").mkdir(parents=True)
    (root / "SKILL.md").write_text("---\nname: standard-skill\ndescription: test\n---\n", encoding="utf-8")
    (root / "scripts" / "run.py").write_text("print('ok')", encoding="utf-8")
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="standard-skill",
            description="test",
            source_path=str(root),
            enabled=enabled,
            dir_hash="a" * 64,
        )
    )
    return registry


def test_run_script_sends_structured_request(monkeypatch, tmp_path: Path) -> None:
    captured = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute(self, request):
            captured.append(request)
            return SkillScriptExecuteResult(
                status="completed",
                exit_code=0,
                stdout="ok",
                stderr="",
                duration_ms=4,
                truncated=False,
            )

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-1")
    try:
        output = asyncio.run(
            create_skill_tool(_registry(tmp_path)).ainvoke(
                {
                    "action_name": "运行脚本",
                    "action": "run_script",
                    "skill_name": "standard-skill",
                    "path": "scripts/run.py",
                    "argv": '["a b", "&&"]',
                    "network_hosts": "[]",
                }
            )
        )
    finally:
        current_thread_id.reset(thread_token)
        current_tool_call_id.reset(call_token)

    assert "exit_code=0" in output
    assert len(captured) == 1
    assert captured[0].argv == ["a b", "&&"]
    assert captured[0].path == "scripts/run.py"


def test_run_script_surfaces_workspace_unavailable_hint(monkeypatch, tmp_path: Path) -> None:
    """全局/远程对话没有本地可写根：宿主返回稳定码，模型必须拿到可自愈提示而不是原始 HTTP 异常。"""
    import httpx

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute(self, _request):
            response = httpx.Response(
                409,
                json={"code": "SKILL_SCRIPT_WORKSPACE_UNAVAILABLE", "message": "x", "retryable": False},
                request=httpx.Request("POST", "http://127.0.0.1/secure/skills/script/execute"),
            )
            raise httpx.HTTPStatusError("409", request=response.request, response=response)

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    thread_token = current_thread_id.set("thread-global")
    call_token = current_tool_call_id.set("call-1")
    try:
        output = asyncio.run(
            create_skill_tool(_registry(tmp_path)).ainvoke(
                {
                    "action_name": "运行脚本",
                    "action": "run_script",
                    "skill_name": "standard-skill",
                    "path": "scripts/run.py",
                }
            )
        )
    finally:
        current_thread_id.reset(thread_token)
        current_tool_call_id.reset(call_token)

    assert output.startswith("SKILL_SCRIPT_WORKSPACE_UNAVAILABLE:")
    assert "本地项目工作区" in output
    assert "HTTPStatusError" not in output


@pytest.mark.parametrize(
    ("code", "phrase", "status", "retryable"),
    [
        ("SKILL_SCRIPT_SNAPSHOT_TOO_LARGE", "这个 Skill 太大", 422, False),
        ("SKILL_SCRIPT_SNAPSHOT_PATH_TOO_LONG", "路径过长", 422, False),
        ("SKILL_SCRIPT_SNAPSHOT_PREPARE_TIMEOUT", "快照准备超时", 504, True),
        ("SKILL_SCRIPT_WORKSPACE_PROTECTED", "更具体的子目录", 422, False),
        ("SKILL_SCRIPT_SANDBOX_RESTORE_FAILED", "下次启动", 500, False),
        ("SKILL_SCRIPT_MEMORY_LIMIT_EXCEEDED", "输出没有保留", 422, False),
    ],
)
def test_run_script_surfaces_snapshot_limit_hints(
    monkeypatch, tmp_path: Path, code: str, phrase: str, status: int, retryable: bool
) -> None:
    """Q-87：快照超限的两种原因各有提示，体积与路径长度不混用；Q-94 的准备超时（504、可重试）另有提示。

    可写根与应用数据 / 安装目录重叠（422、不可重试）要引导用户换绑子目录，而不是让模型重试。
    超出沙盒内存上限（422、不可重试）要说明输出没有保留、原样重试无效。
    """
    import httpx

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute(self, _request):
            response = httpx.Response(
                status,
                json={"code": code, "message": "x", "retryable": retryable},
                request=httpx.Request("POST", "http://127.0.0.1/secure/skills/script/execute"),
            )
            raise httpx.HTTPStatusError(str(status), request=response.request, response=response)

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-1")
    try:
        output = asyncio.run(
            create_skill_tool(_registry(tmp_path)).ainvoke(
                {
                    "action_name": "运行脚本",
                    "action": "run_script",
                    "skill_name": "standard-skill",
                    "path": "scripts/run.py",
                }
            )
        )
    finally:
        current_thread_id.reset(thread_token)
        current_tool_call_id.reset(call_token)

    assert output.startswith(f"{code}:")
    assert phrase in output
    assert "HTTPStatusError" not in output


def test_run_script_rejects_non_scripts_path(tmp_path: Path) -> None:
    output = asyncio.run(
        create_skill_tool(_registry(tmp_path)).ainvoke(
            {
                "action_name": "运行脚本",
                "action": "run_script",
                "skill_name": "standard-skill",
                "path": "SKILL.md",
            }
        )
    )
    assert "scripts/" in output


def test_builtin_without_scripts_loads_without_grant(monkeypatch, tmp_path: Path) -> None:
    """纯文档型内置 Skill（docx / pptx / xlsx / plugin-creator）没有 scripts/，load 不得依赖宿主授权。"""
    root = tmp_path / "docs-only"
    root.mkdir()
    (root / "SKILL.md").write_text(
        "---\nname: docs-only\ndescription: test\n---\nBody text.\n",
        encoding="utf-8",
    )
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name="docs-only",
            description="test",
            source_path=str(root),
            enabled=True,
            dir_hash="b" * 64,
            is_builtin=True,
        )
    )

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_grant(self, **_kwargs):
            raise RuntimeError("SKILL_SCRIPT_PATH_INVALID")

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    thread_token = current_thread_id.set("thread-1")
    try:
        output = asyncio.run(
            create_skill_tool(registry).ainvoke(
                {"action_name": "加载技能", "action": "load", "skill_name": "docs-only"}
            )
        )
    finally:
        current_thread_id.reset(thread_token)
    assert "failed to authorize" not in output
    assert "Body text." in output


def test_builtin_must_be_loaded_and_is_regranted_per_call(monkeypatch, tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    skill = registry.get("standard-skill")
    assert skill is not None
    skill.is_builtin = True
    calls: list[str] = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_grant(self, **_kwargs):
            calls.append("grant")

        async def skill_script_execute(self, _request):
            calls.append("execute")
            return SkillScriptExecuteResult(
                status="completed",
                exit_code=0,
                stdout="",
                stderr="",
                duration_ms=1,
                truncated=False,
            )

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    tool = create_skill_tool(registry)
    args = {
        "action_name": "运行脚本",
        "action": "run_script",
        "skill_name": "standard-skill",
        "path": "scripts/run.py",
    }
    not_loaded = asyncio.run(tool.ainvoke(args))
    assert "load" in not_loaded

    registry.load_instructions("standard-skill")
    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-1")
    try:
        asyncio.run(tool.ainvoke(args))
    finally:
        current_thread_id.reset(thread_token)
        current_tool_call_id.reset(call_token)
    assert calls == ["grant", "execute"]
