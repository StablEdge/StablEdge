"""提示词和工具说明按宿主平台取文字：Linux 上换掉 Windows 专属的几处，其它平台一个字不变。

三类检查：
- 非 Linux 平台拿到的就是各模块里的原文对象（没有经过任何替换）；
- `app.linux_wording` 的对照表每一条都还能在原文里找到整行（原文改了措辞、对照表没跟上会在这里报）；
- Linux 上拼出的文字不再出现 PowerShell / CMD 的写法，两个平台通用的内容还在。

browser 工具说明的用例在 `test_linux_wording_browser.py`，<browser_rules> 的在 `agent/prompts/test_browser_rules.py`。
"""

from __future__ import annotations

import sys

import pytest

from app import host_platform, linux_wording
from app.agent.prompts import core, shell_runtime_rules
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.primitives.tools import StructuredTool
from app.tools import schedule_constants, secret_env_wording, shell_schema, terminal_description
from app.tools.secret_env_tool import secret_env
from app.tools.shell_schema import TerminalExecuteInput, shell_param_description
from app.tools.shell_tool import terminal
from app.tools.terminal_description import build_terminal_description

_LINUX = "linux"
_NON_LINUX_PLATFORMS = ("win32", "darwin")
#: Linux 上发给模型的文字里不该再出现的 Windows 写法。
_WINDOWS_ONLY_WORDS = (
    "PowerShell",
    "CMD",
    "power_shell",
    "$LASTEXITCODE",
    "findstr",
    "Tee-Object",
    "@'",
    "taskkill",
    "Get-NetTCPConnection",
    "%VAR%",
    ".bat",
    "On Windows",
    "(Windows)",
)
#: 与 test_shell_runtime_rules.py 同一个预算：Linux 的 description 也不能写长。
_TERMINAL_DESCRIPTION_BUDGET = 2000


def _pin(monkeypatch: pytest.MonkeyPatch, platform: str) -> None:
    monkeypatch.setattr(host_platform, "current_platform", lambda: platform)


def _assert_no_windows_words(text: str) -> None:
    for word in _WINDOWS_ONLY_WORDS:
        assert word not in text, word


# ── 平台判断与换行工具 ─────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("platform", "expected"),
    [("linux", True), ("linux2", True), ("win32", False), ("darwin", False), ("cygwin", False)],
)
def test_is_linux_by_platform_value(platform: str, expected: bool) -> None:
    assert host_platform.is_linux(platform) is expected


def test_is_linux_defaults_to_current_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    assert host_platform.is_linux() is sys.platform.startswith("linux")
    _pin(monkeypatch, _LINUX)
    assert host_platform.is_linux()
    _pin(monkeypatch, "win32")
    assert not host_platform.is_linux()


def test_replace_lines_swaps_drops_and_keeps() -> None:
    text = "head\n- old\n- gone\n- same\ntail"
    replaced = linux_wording.replace_lines(text, {"- old": "- new", "- gone": None, "- absent": "- unused"})
    assert replaced == "head\n- new\n- same\ntail"
    # 只认整行：行内出现同样的字不算。
    assert linux_wording.replace_lines("x - old y", {"- old": "- new"}) == "x - old y"
    assert linux_wording.unmatched_lines(text, {"- old": "- new", "- absent": None}) == ["- absent"]


# ── <terminal_rules> ──────────────────────────────────────────────────────────


@pytest.mark.parametrize("platform", _NON_LINUX_PLATFORMS)
def test_terminal_rules_are_the_original_text_off_linux(monkeypatch: pytest.MonkeyPatch, platform: str) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", False)
    _pin(monkeypatch, platform)
    assert get_shell_runtime_rules() is shell_runtime_rules._LOCAL_RULES


def test_every_terminal_rule_replacement_still_matches_the_original() -> None:
    assert linux_wording.unmatched_lines(shell_runtime_rules._LOCAL_RULES, linux_wording.TERMINAL_RULE_LINES) == []


def test_terminal_rules_on_linux_use_bash_wording(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", False)
    _pin(monkeypatch, _LINUX)
    rules = get_shell_runtime_rules()
    _assert_no_windows_words(rules)
    for marker in (
        "Commands run in bash",
        "python - <<'PY' ... PY",
        "set -o pipefail",
        "pipe it through tee to a file",
        "the system Git",
        "grep / rg / git grep exit 1 when nothing matches",
        "Put git grep options before the pattern",
    ):
        assert marker in rules
    original = shell_runtime_rules._LOCAL_RULES.split("\n")
    lines = rules.split("\n")
    # 只换行、不增删行；没进对照表的行（两个平台通用）原样保留。
    assert len(lines) == len(original)
    assert lines[0] == original[0] and lines[-1] == original[-1]
    shared = [line for line in original if line not in linux_wording.TERMINAL_RULE_LINES]
    assert shared and all(line in lines for line in shared)


def test_schedule_rule_still_follows_sleep_rule_on_linux(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", True)
    _pin(monkeypatch, _LINUX)
    rules = get_shell_runtime_rules()
    assert f"{shell_runtime_rules._SLEEP_RULE}\n{shell_runtime_rules._SCHEDULE_RULE}" in rules
    _assert_no_windows_words(rules)


def test_remote_rules_do_not_depend_on_the_host_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", False)
    _pin(monkeypatch, _LINUX)
    assert get_shell_runtime_rules(remote_workspace=True) is shell_runtime_rules._REMOTE_RULES


# ── terminal 工具说明与 shell 参数 ─────────────────────────────────────────────


@pytest.mark.parametrize("platform", _NON_LINUX_PLATFORMS)
def test_terminal_description_is_the_original_text_off_linux(platform: str) -> None:
    assert build_terminal_description(platform) is terminal_description.TERMINAL_TOOL_DESCRIPTION
    assert shell_param_description(platform) is shell_schema.SHELL_PARAM_DESCRIPTION


def test_every_process_cleanup_replacement_still_matches_the_original() -> None:
    cleanup = terminal_description._PROCESS_CLEANUP
    assert linux_wording.unmatched_lines(cleanup, linux_wording.PROCESS_CLEANUP_LINES) == []


def test_terminal_description_on_linux_drops_windows_shells() -> None:
    description = build_terminal_description(_LINUX)
    _assert_no_windows_words(description)
    sections = description.split("\n\n")
    assert sections[0] == terminal_description.TERMINAL_TOOL_SUMMARY
    assert sections[1] == linux_wording.TERMINAL_SHELL_SECTION
    # execute 与常驻终端两段两个平台共用。
    assert sections[2] == terminal_description._EXECUTE
    assert sections[3] == terminal_description._PERSISTENT
    assert len(sections) == 5
    for marker in (
        "killing by name ends this conversation and the gateway blocks it",
        "Confirm the PID is one you started",
        "ss -ltnp | grep <port> or lsof -i :<port>, then kill <pid>",
    ):
        assert marker in sections[4]
    assert len(description) <= _TERMINAL_DESCRIPTION_BUDGET


def test_shell_param_description_on_linux_names_no_windows_shell() -> None:
    description = shell_param_description(_LINUX)
    _assert_no_windows_words(description)
    assert "bash" in description and "Leave it empty" in description


def test_tool_objects_carry_the_text_of_the_running_platform() -> None:
    assert terminal.description == build_terminal_description(sys.platform)
    assert TerminalExecuteInput.model_fields["shell"].description == shell_param_description(sys.platform)
    assert ("(bash)" in secret_env.description) is host_platform.is_linux(sys.platform)


# ── <host_protection> ─────────────────────────────────────────────────────────


@pytest.mark.parametrize("platform", _NON_LINUX_PLATFORMS)
def test_host_protection_is_the_original_text_off_linux(platform: str) -> None:
    text = core.safety_guard_text(platform)
    assert text is core._DEFAULT_SAFETY_GUARD
    assert "install directory or %APPDATA%\\StablEdge*, except conversation outputs" in text


def test_host_protection_on_linux_names_the_config_data_and_cache_directories() -> None:
    text = core.safety_guard_text(_LINUX)
    assert "%APPDATA%" not in text
    assert (
        "install directory or ~/.config/StablEdge*, ~/.local/share/StablEdge* and ~/.cache/StablEdge* "
        "(or the same names under $XDG_CONFIG_HOME, $XDG_DATA_HOME and $XDG_CACHE_HOME), "
        "or the directories named after the app's identifier under the same locations "
        "(web view data and staged update packages are kept there), except"
    ) in text
    # 只换了目录那一处，其余文字与原文相同。
    linux_location = linux_wording.app_data_location(core.PRODUCT_NAME)
    assert text.replace(linux_location, core._DEFAULT_APP_DATA_LOCATION) == core._DEFAULT_SAFETY_GUARD


def test_safety_guard_constant_matches_the_running_platform() -> None:
    assert core.SAFETY_GUARD == core.safety_guard_text(sys.platform)


# ── secret_env ────────────────────────────────────────────────────────────────


def test_secret_env_local_reference_per_platform(monkeypatch: pytest.MonkeyPatch) -> None:
    _pin(monkeypatch, "win32")
    windows = secret_env_wording.local_reference(["OSS_ID", "OSS_SECRET"])
    assert windows == "命令里用 $env:OSS_ID、$env:OSS_SECRET（PowerShell）或 %NAME%（CMD）引用；"
    _pin(monkeypatch, _LINUX)
    assert secret_env_wording.local_reference(["OSS_ID", "OSS_SECRET"]) == "命令里用 $OSS_ID、$OSS_SECRET（bash）引用；"


def test_secret_env_local_reference_still_matches_the_docstring() -> None:
    # 工具对象的 description 在 Linux 上已经换过，原文取函数自己的 docstring。
    docstring = secret_env.coroutine.__doc__ or ""
    assert len(linux_wording.SECRET_ENV_LOCAL_REFERENCE.findall(docstring)) == 1


def test_secret_env_description_on_linux_keeps_remote_wording() -> None:
    docstring = secret_env.coroutine.__doc__ or ""
    text = linux_wording.secret_env_description(docstring)
    assert "``$OPENAI_API_KEY`` (bash);" in text
    assert "(CMD)" not in text
    # SSH 远端可能是 Windows，这半句与宿主平台无关，留着。
    assert "remote commands use ``$OPENAI_API_KEY`` (sh) / ``$env:OPENAI_API_KEY`` (Windows PowerShell)" in text


def _sample_tool() -> StructuredTool:
    async def _noop() -> str:
        return "ok"

    found = linux_wording.SECRET_ENV_LOCAL_REFERENCE.search(secret_env.coroutine.__doc__ or "")
    assert found is not None
    return StructuredTool.from_function(coroutine=_noop, name="sample", description=f"Usage: {found.group(0)}")


def test_with_local_shell_wording_only_rewrites_on_linux(monkeypatch: pytest.MonkeyPatch) -> None:
    _pin(monkeypatch, "win32")
    untouched = _sample_tool()
    before = untouched.description
    assert secret_env_wording.with_local_shell_wording(untouched) is untouched
    assert untouched.description is before

    _pin(monkeypatch, _LINUX)
    rewritten = secret_env_wording.with_local_shell_wording(_sample_tool())
    assert rewritten.description == "Usage: reference it in the command as ``$OPENAI_API_KEY`` (bash);"
