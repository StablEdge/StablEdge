"""``no_window_kwargs``：Windows 下带 CREATE_NO_WINDOW，其他平台为空。"""

import subprocess
import sys

import pytest

from app.process.no_window import CREATE_NO_WINDOW, WINDOWS_PLATFORM, no_window_kwargs


def test_windows_platform_hides_console_window() -> None:
    assert no_window_kwargs(WINDOWS_PLATFORM) == {"creationflags": CREATE_NO_WINDOW}


@pytest.mark.parametrize("platform", ["linux", "darwin"])
def test_other_platforms_pass_nothing(platform: str) -> None:
    assert no_window_kwargs(platform) == {}


def test_default_follows_current_platform() -> None:
    expected = {"creationflags": CREATE_NO_WINDOW} if sys.platform == WINDOWS_PLATFORM else {}
    assert no_window_kwargs() == expected


@pytest.mark.skipif(sys.platform != WINDOWS_PLATFORM, reason="subprocess.CREATE_NO_WINDOW is Windows-only")
def test_constant_matches_stdlib_value() -> None:
    assert CREATE_NO_WINDOW == subprocess.CREATE_NO_WINDOW


def test_result_is_a_fresh_dict() -> None:
    first = no_window_kwargs(WINDOWS_PLATFORM)
    first.clear()
    assert no_window_kwargs(WINDOWS_PLATFORM) == {"creationflags": CREATE_NO_WINDOW}
