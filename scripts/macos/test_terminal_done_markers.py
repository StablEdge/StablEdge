"""M7 回归（pytest）：真实 PTY 里的 bash（mac 为 3.2）+ 内置集成脚本，
验证「命令结束」标记只在交互 shell 顶层命令跑完时出现。

运行：python -m pytest scripts/macos/test_terminal_done_markers.py -q
不依赖项目构建；Windows 上跳过（无 pty 模块，且 Windows 宿主不走这条路径）。
"""

from __future__ import annotations

import os
import sys

import pytest

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="需要 POSIX pty")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import repro_terminal_done as repro  # noqa: E402


@pytest.fixture(scope="module")
def fixed_results(tmp_path_factory):
    work = os.path.realpath(str(tmp_path_factory.mktemp("m7work")))
    return repro.scenarios(repro.DEFAULT_SCRIPT, True, work)


def test_long_command_reports_done_only_after_it_finishes(fixed_results):
    seen, buf = fixed_results["create+long"]
    assert len(seen) == 1, seen
    t, cmd, code = seen[0]
    assert t >= 1.9 and code == 0
    assert cmd == "sleep 2; pwd; echo LONG_DONE"
    assert b'cd "' not in buf, "工作目录不应再以可见 cd 命令写入 PTY"


def test_nested_shells_pipes_and_subshells_do_not_emit_done(fixed_results):
    seen, buf = fixed_results["gate script"]
    assert len(seen) == 1, seen
    assert seen[0][0] >= 2.0
    assert b"GATE_DONE" in buf


def test_first_prompt_with_existing_history_is_not_a_command(fixed_results):
    seen, _ = fixed_results["idle w/ history"]
    assert seen == []


def test_every_command_reports_done_even_when_history_skips_it(fixed_results):
    seen, _ = fixed_results["ignoredups"]
    assert [cmd for _, cmd, _ in seen] == ["echo same", None, None], seen


def test_legacy_host_bootstrap_reproduces_the_early_done(tmp_path):
    """修复前的宿主行为（PTY 写 cd 行）：长命令开始后 0.0x 秒就出 D——即 M7 现象。"""
    work = os.path.realpath(str(tmp_path))
    seen, _ = repro.run(repro.DEFAULT_SCRIPT, fixed=False, cwd=work,
                        command="sleep 2; echo LONG_DONE", seconds=1.0)
    assert seen and seen[0][0] < 1.0
    assert seen[0][1].startswith('cd "')
