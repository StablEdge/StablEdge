"""`run_script` 发给宿主的 `network_hosts`：模型不传时用 Skill 自己声明的主机，传了就用传的（空名单也算传了）。"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest

from app.runtime.context import current_thread_id, current_tool_call_id
from app.security_proxy.skill_script import SkillScriptExecuteResult
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.skill_tool import create_skill_tool

_SKILL = "declares-network"
_SCRIPT = "scripts/run.py"
_DECLARED = ["api.example.com", "cdn.example.com"]


def _registry(tmp_path: Path, frontmatter: dict[str, Any]) -> SkillRegistry:
    root = tmp_path / _SKILL
    (root / "scripts").mkdir(parents=True)
    (root / "SKILL.md").write_text(f"---\nname: {_SKILL}\ndescription: test\n---\n", encoding="utf-8")
    (root / _SCRIPT).write_text("print('ok')", encoding="utf-8")
    registry = SkillRegistry()
    registry.register(
        SkillMetadata(
            name=_SKILL,
            description="test",
            source_path=str(root),
            enabled=True,
            dir_hash="a" * 64,
            raw_frontmatter=frontmatter,
        )
    )
    return registry


def _sent_hosts(monkeypatch: pytest.MonkeyPatch, registry: SkillRegistry, extra: dict[str, Any]) -> list[str]:
    captured = []

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute(self, request):
            captured.append(request)
            return SkillScriptExecuteResult(
                status="completed", exit_code=0, stdout="ok", stderr="", duration_ms=4, truncated=False
            )

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-1")
    call = {
        "action_name": "运行脚本",
        "action": "run_script",
        "skill_name": _SKILL,
        "path": _SCRIPT,
        **extra,
    }
    try:
        output = asyncio.run(create_skill_tool(registry).ainvoke(call))
    finally:
        current_thread_id.reset(thread_token)
        current_tool_call_id.reset(call_token)
    assert "exit_code=0" in output
    assert len(captured) == 1
    return captured[0].network_hosts


def test_omitted_hosts_fall_back_to_the_skill_declaration(monkeypatch, tmp_path: Path) -> None:
    registry = _registry(tmp_path, {"network": {"hosts": _DECLARED}})
    assert _sent_hosts(monkeypatch, registry, {}) == _DECLARED


def test_omitted_hosts_without_a_declaration_send_an_empty_list(monkeypatch, tmp_path: Path) -> None:
    assert _sent_hosts(monkeypatch, _registry(tmp_path, {}), {}) == []


@pytest.mark.parametrize("empty", [[], "[]"])
def test_an_explicit_empty_list_is_sent_as_given(monkeypatch, tmp_path: Path, empty: Any) -> None:
    registry = _registry(tmp_path, {"network": {"hosts": _DECLARED}})
    assert _sent_hosts(monkeypatch, registry, {"network_hosts": empty}) == []


def test_explicit_hosts_replace_the_declaration(monkeypatch, tmp_path: Path) -> None:
    registry = _registry(tmp_path, {"network": {"hosts": _DECLARED}})
    assert _sent_hosts(monkeypatch, registry, {"network_hosts": ["other.example.com"]}) == ["other.example.com"]
