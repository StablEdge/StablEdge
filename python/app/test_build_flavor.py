"""`build.py` 按形态处理团队版路由：团队形态显式打进按字符串 import 的模块并自检，me 形态一个都不带。"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest

import build
import build_extras
from app.api.team_routes import TEAM_SELF_CHECK_FLAG, team_runtime_modules
from app.flavor import FLAVOR_ENV, FLAVOR_ME


def _hidden(command: list[str]) -> list[str]:
    return [command[i + 1] for i, arg in enumerate(command) if arg == "--hidden-import"]


def test_team_flavor_bundles_the_string_imported_team_modules(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(FLAVOR_ENV, raising=False)
    modules = build.team_hidden_imports()
    assert modules and modules == team_runtime_modules()
    command = build.sidecar_command(
        "py", "agent-sidecar-x", Path("skills"), build_extras.Extras(), team_modules=modules
    )
    assert _hidden(command) == [*build.HIDDEN_IMPORTS, *modules]


def test_me_flavor_bundles_no_team_module(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)
    assert build.team_hidden_imports() == ()
    command = build.sidecar_command("py", "agent-sidecar-x", Path("skills"), build_extras.Extras())
    assert _hidden(command) == build.HIDDEN_IMPORTS


@pytest.mark.parametrize(("flavor", "checked"), [(None, True), (FLAVOR_ME, False)])
def test_only_the_team_sidecar_runs_the_team_route_self_check(
    monkeypatch: pytest.MonkeyPatch, flavor: str | None, checked: bool
) -> None:
    if flavor is None:
        monkeypatch.delenv(FLAVOR_ENV, raising=False)
    else:
        monkeypatch.setenv(FLAVOR_ENV, flavor)
    with (
        patch.object(build.subprocess, "run") as run,
        patch.object(build.shutil, "copytree"),
        patch.object(build, "run_self_check") as self_check,
        # mac 分支：本机是 macOS 时 build_sidecar 还会改写手册、准备 macOS 12 兼容版 pdfium（保护清单 §52 / §40），
        # 这里只测形态分支，两步都替身掉。
        patch.object(build, "apply_macos_overlay", return_value=[]),
        patch.object(build, "macos12_pdfium_compat_args", return_value=[]),
    ):
        build.build_sidecar("py", "x86_64-test", build_extras.Extras())
    run.assert_called_once()
    if checked:
        self_check.assert_called_once_with("agent-sidecar-x86_64-test", TEAM_SELF_CHECK_FLAG, "Sidecar team routes")
    else:
        self_check.assert_not_called()


def test_self_check_failure_fails_the_build(tmp_path: Path) -> None:
    failed = build.subprocess.CompletedProcess(args=[], returncode=1, stdout='{"ok": false}\n', stderr="")
    with patch.object(build.subprocess, "run", return_value=failed), pytest.raises(SystemExit):
        build.run_self_check("agent-sidecar-x", TEAM_SELF_CHECK_FLAG, "Sidecar team routes")
    passed = build.subprocess.CompletedProcess(args=[], returncode=0, stdout='{"ok": true}\n', stderr="")
    with patch.object(build.subprocess, "run", return_value=passed) as run:
        build.run_self_check("agent-sidecar-x", TEAM_SELF_CHECK_FLAG, "Sidecar team routes")
    assert run.call_args.args[0][1] == TEAM_SELF_CHECK_FLAG
