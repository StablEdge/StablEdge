"""Linux 上「沙箱不可用」的原因码 → 一句话；以及它接进 `run_script` 提示的那一处。"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import httpx
import pytest

from app.runtime.context import current_thread_id, current_tool_call_id
from app.skills.registry import SkillMetadata, SkillRegistry
from app.tools.skill_script_platform_hints import (
    LINUX_SANDBOX_UNAVAILABLE_REASONS,
    sandbox_unavailable_reason_hint,
)
from app.tools.skill_tool import create_skill_tool

LINUX = "linux"
SANDBOX_UNAVAILABLE = "SKILL_SCRIPT_SANDBOX_UNAVAILABLE"
WORKSPACE_UNAVAILABLE = "SKILL_SCRIPT_WORKSPACE_UNAVAILABLE"
BWRAP_NOT_FOUND = "SBX_BWRAP_NOT_FOUND"
# 和宿主那张单子一一对应（src-tauri/src/security/sandbox/linux_unavailable_reason.rs）。
HOST_REPORTABLE_REASONS = {
    "SBX_LANDLOCK_UNAVAILABLE",
    "SBX_BWRAP_NOT_FOUND",
    "SBX_BWRAP_UNTRUSTED",
    "SBX_BWRAP_VERSION_UNKNOWN",
    "SBX_USERNS_DISABLED",
    "SBX_USERNS_APPARMOR",
    "SBX_SELFTEST_FAILED",
    "LAUNCHER_MISSING",
    "PROBE_PROTO_TOO_OLD",
    "PROBE_SPAWN_FAILED",
    "PROBE_WAIT_FAILED",
    "PROBE_TIMEOUT",
    "PROBE_REPORT_MISSING",
    "PROBE_EXIT_MISMATCH",
}
# 句子里不该出现的字样：页面名字由统一的那一句接，不散在各句里；不写具体的包管理命令；不带路径。
FORBIDDEN_IN_SENTENCES = ("设置", "apt", "dnf", "/", "\\", "sudo")
# 设置里沙箱状态页的名字，和前端导航一致。
STATUS_PAGE_ZH = "设置 › 高级与诊断 › 沙箱状态"
STATUS_PAGE_EN = "Settings › Advanced and diagnostics › Sandbox status"
# AppArmor 那句只写原因：修法分五种情况，步骤在沙箱状态页上。
APPARMOR = "SBX_USERNS_APPARMOR"
FIX_WORDS_NOT_IN_APPARMOR_SENTENCE = ("重新安装", "恢复", "重新加载", "apparmor_parser")


def _hint(reason: object, *, platform: str = LINUX, code: str = SANDBOX_UNAVAILABLE) -> str:
    return sandbox_unavailable_reason_hint(platform, code, {"code": code, "reason": reason})


def test_table_matches_the_host_list() -> None:
    assert set(LINUX_SANDBOX_UNAVAILABLE_REASONS) == HOST_REPORTABLE_REASONS


@pytest.mark.parametrize("reason", sorted(HOST_REPORTABLE_REASONS))
def test_every_reason_gets_its_sentence_the_code_and_the_who_fixes_it_part(reason: str) -> None:
    hint = _hint(reason)
    assert LINUX_SANDBOX_UNAVAILABLE_REASONS[reason] in hint
    assert f"（{reason}）" in hint
    assert "用户本人或系统管理员" in hint
    assert "不要自己用终端" in hint


@pytest.mark.parametrize("reason", sorted(HOST_REPORTABLE_REASONS))
def test_sentences_stay_clear_of_paths_commands_and_the_settings_page(reason: str) -> None:
    sentence = LINUX_SANDBOX_UNAVAILABLE_REASONS[reason]
    for word in FORBIDDEN_IN_SENTENCES:
        assert word not in sentence


@pytest.mark.parametrize("reason", sorted(HOST_REPORTABLE_REASONS))
def test_every_reason_points_at_the_sandbox_status_page_before_who_fixes_it(reason: str) -> None:
    hint = _hint(reason)
    assert STATUS_PAGE_ZH in hint
    assert STATUS_PAGE_EN in hint
    assert hint.index(LINUX_SANDBOX_UNAVAILABLE_REASONS[reason]) < hint.index(STATUS_PAGE_ZH)
    assert hint.index(STATUS_PAGE_ZH) < hint.index("用户本人或系统管理员")


def test_apparmor_sentence_gives_the_cause_and_no_fix_steps() -> None:
    sentence = LINUX_SANDBOX_UNAVAILABLE_REASONS[APPARMOR]
    assert "AppArmor" in sentence
    for word in FIX_WORDS_NOT_IN_APPARMOR_SENTENCE:
        assert word not in sentence
    assert "不用重启应用" in _hint(APPARMOR)


def test_missing_bubblewrap_says_what_to_install_and_that_no_restart_is_needed() -> None:
    hint = _hint(BWRAP_NOT_FOUND)
    assert "bubblewrap" in hint
    assert "软件包管理器" in hint
    assert "不用重启应用" in hint


def test_old_launcher_says_restart_first() -> None:
    hint = _hint("PROBE_PROTO_TOO_OLD")
    assert "请重启应用" in hint
    assert "不用重启应用" not in hint


@pytest.mark.parametrize(
    "reason",
    [None, "", "SBX_SOMETHING_NEW", "UNRECOGNIZED", "/home/someone/notes", 7, True, ["SBX_BWRAP_NOT_FOUND"]],
)
def test_unknown_or_malformed_reason_adds_nothing(reason: object) -> None:
    assert _hint(reason) == ""


def test_body_without_a_reason_adds_nothing() -> None:
    assert sandbox_unavailable_reason_hint(LINUX, SANDBOX_UNAVAILABLE, {"code": SANDBOX_UNAVAILABLE}) == ""
    assert sandbox_unavailable_reason_hint(LINUX, SANDBOX_UNAVAILABLE, {}) == ""


@pytest.mark.parametrize("platform", ["win32", "darwin"])
def test_other_platforms_add_nothing(platform: str) -> None:
    assert _hint(BWRAP_NOT_FOUND, platform=platform) == ""


def test_other_codes_add_nothing() -> None:
    assert _hint(BWRAP_NOT_FOUND, code=WORKSPACE_UNAVAILABLE) == ""


def _registry(tmp_path: Path) -> SkillRegistry:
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
            enabled=True,
            dir_hash="a" * 64,
        )
    )
    return registry


def _run_script_failing_with(monkeypatch, tmp_path: Path, body: dict[str, object]) -> str:
    """让宿主对本地 Skill 的 `run_script` 返回给定的错误体，取模型看到的那段话。"""

    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute(self, _request):
            response = httpx.Response(
                503,
                json=body,
                request=httpx.Request("POST", "http://127.0.0.1/secure/skills/script/execute"),
            )
            raise httpx.HTTPStatusError("503", request=response.request, response=response)

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-1")
    try:
        return asyncio.run(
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


def _unavailable_body(**extra: object) -> dict[str, object]:
    return {"code": SANDBOX_UNAVAILABLE, "message": "x", "retryable": False, **extra}


def test_run_script_output_is_unchanged_without_a_known_reason(monkeypatch, tmp_path: Path) -> None:
    """没有 `reason`、或者是表外的码：模型看到的和加这个字段之前一字不差（所有平台）。"""
    plain = _run_script_failing_with(monkeypatch, tmp_path / "a", _unavailable_body())
    unknown = _run_script_failing_with(monkeypatch, tmp_path / "b", _unavailable_body(reason="SBX_SOMETHING_NEW"))
    assert unknown == plain
    assert "SBX_SOMETHING_NEW" not in unknown


def test_run_script_appends_the_reason_only_on_linux(monkeypatch, tmp_path: Path) -> None:
    plain = _run_script_failing_with(monkeypatch, tmp_path / "a", _unavailable_body())
    known = _run_script_failing_with(monkeypatch, tmp_path / "b", _unavailable_body(reason=BWRAP_NOT_FOUND))
    if sys.platform.startswith(LINUX):
        assert known == plain + _hint(BWRAP_NOT_FOUND)
        assert known.startswith(f"{SANDBOX_UNAVAILABLE}: ")
    else:
        assert known == plain
