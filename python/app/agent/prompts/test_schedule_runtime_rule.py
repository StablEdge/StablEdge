"""sleep / schedule_create 分工说明只在对话定时开关打开时进 <terminal_rules>，关闭时输出与原来逐字一致。"""

from __future__ import annotations

import pytest

from app import host_platform
from app.agent.prompts import shell_runtime_rules
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.tools import schedule_constants

_SCHEDULE_MARKER = "call schedule_create instead"


@pytest.mark.parametrize("remote", [False, True])
def test_rule_absent_when_switch_off(monkeypatch: pytest.MonkeyPatch, remote: bool) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", False)
    # 逐字比对的是 Windows 原文；Linux 上换行后的文字由 app/test_linux_wording.py 管。
    monkeypatch.setattr(host_platform, "current_platform", lambda: "win32")
    rules = get_shell_runtime_rules(remote_workspace=remote)
    assert _SCHEDULE_MARKER not in rules
    assert rules == (shell_runtime_rules._REMOTE_RULES if remote else shell_runtime_rules._LOCAL_RULES)


@pytest.mark.parametrize("remote", [False, True])
def test_rule_follows_sleep_rule_when_switch_on(monkeypatch: pytest.MonkeyPatch, remote: bool) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", True)
    rules = get_shell_runtime_rules(remote_workspace=remote)
    assert rules.count(_SCHEDULE_MARKER) == 1
    assert f"{shell_runtime_rules._SLEEP_RULE}\n{shell_runtime_rules._SCHEDULE_RULE}" in rules
    for phrase in ("short wait", "tomorrow or later", "recurring", "survive an app restart"):
        assert phrase in rules
