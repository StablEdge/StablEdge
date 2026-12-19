from __future__ import annotations

import pytest

from app.tools.skill_script_platform_hints import (
    LINUX_GATEWAY_ERROR_HINTS,
    platform_gateway_error_hints,
)

SANDBOX_UNAVAILABLE = "SKILL_SCRIPT_SANDBOX_UNAVAILABLE"
BASH_RUNTIME_NOT_FOUND = "SKILL_SCRIPT_BASH_RUNTIME_NOT_FOUND"
SANDBOX_TEMP_ON_MEMORY_FS = "SKILL_SCRIPT_SANDBOX_TEMP_ON_MEMORY_FS"
WORKSPACE_OVERLAPS_SANDBOX_TEMP = "SKILL_SCRIPT_WORKSPACE_OVERLAPS_SANDBOX_TEMP"


def test_linux_overrides_sandbox_and_bash_hints() -> None:
    hints = platform_gateway_error_hints("linux")
    assert hints[SANDBOX_UNAVAILABLE]
    assert hints[BASH_RUNTIME_NOT_FOUND]


def test_linux_sandbox_unavailable_hint_no_longer_mentions_the_network() -> None:
    """Linux 上脚本每次都有网，「带了 network_hosts 就不执行」那种情形没有了，提示里不能还留着。"""
    hint = platform_gateway_error_hints("linux")[SANDBOX_UNAVAILABLE]
    assert "联网" not in hint
    assert "network_hosts" not in hint
    assert "不要改用终端" in hint


def test_linux_memory_backed_temp_dir_hint_says_what_to_change() -> None:
    hint = platform_gateway_error_hints("linux")[SANDBOX_TEMP_ON_MEMORY_FS]
    assert "XDG_DATA_HOME" in hint
    assert "重试无效" in hint


def test_linux_workspace_overlap_hint_says_what_to_change() -> None:
    hint = platform_gateway_error_hints("linux")[WORKSPACE_OVERLAPS_SANDBOX_TEMP]
    assert "项目文件夹" in hint
    assert "重试无效" in hint
    assert "不要改用终端" in hint


def test_linux_hints_are_a_copy() -> None:
    hints = platform_gateway_error_hints("linux")
    hints[SANDBOX_UNAVAILABLE] = "changed"
    hints.pop(BASH_RUNTIME_NOT_FOUND)
    assert LINUX_GATEWAY_ERROR_HINTS[SANDBOX_UNAVAILABLE] != "changed"
    assert BASH_RUNTIME_NOT_FOUND in LINUX_GATEWAY_ERROR_HINTS


@pytest.mark.parametrize("platform", ["win32", "darwin"])
def test_other_platforms_have_no_overrides(platform: str) -> None:
    assert platform_gateway_error_hints(platform) == {}
