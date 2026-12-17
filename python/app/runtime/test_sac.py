"""智能应用控制（SAC）：宿主状态解析、提示词随状态切换、拦截特征识别，以及跨进程常量对照。"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.agent.prompts import shell_runtime_rules
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.install_approval.constants import RISK_SAC_BLOCKS_NEW_MODULES
from app.ipc.generated_constants import (
    SHELL_END_LINE_CODE,
    SHELL_END_LINE_OUTCOME_FIELD,
    SHELL_END_LINE_REASON,
    SHELL_END_LINE_TAG,
)
from app.runtime import sac
from app.tools.shell_outcome import append_shell_end

_ROOT = Path(__file__).resolve().parents[3]
_RUST_SAC = _ROOT / "src-tauri" / "src" / "sac" / "mod.rs"
_RUST_CODES = _ROOT / "src-tauri" / "src" / "sac" / "codes.rs"
_ERROR_DOC = _ROOT / "docs" / "error-codes.md"
_FRONT_RISKS = _ROOT / "src" / "features" / "abilities" / "install-approval" / "constants.ts"
_ZH_CHAT = _ROOT / "src" / "i18n" / "locales" / "zh-CN" / "chat.json"

_PY_BLOCKED_EN = (
    "ImportError: DLL load failed while importing _imaging: An Application Control policy has blocked this file."
)
#: 本地化系统上消息正文是译文，只剩通用的加载失败特征。
_PY_BLOCKED_LOCALIZED = "ImportError: DLL load failed while importing _imaging: <localized message>"
_NODE_BLOCKED_LOCALIZED = "Error: <localized message>\n  code: 'ERR_DLOPEN_FAILED'"
_WINERROR = "OSError: [WinError 4551] <localized message>"
_SHELL_RESULT = {SHELL_END_LINE_OUTCOME_FIELD: {SHELL_END_LINE_REASON: "exited", SHELL_END_LINE_CODE: 1}}


@pytest.fixture
def state(monkeypatch: pytest.MonkeyPatch):
    def set_state(value: str | None) -> None:
        if value is None:
            monkeypatch.delenv(sac.SAC_STATE_ENV, raising=False)
        else:
            monkeypatch.setenv(sac.SAC_STATE_ENV, value)

    return set_state


@pytest.mark.parametrize(
    ("raw", "expected", "blocks"),
    [
        ("off", sac.SAC_STATE_OFF, False),
        ("on", sac.SAC_STATE_ON, True),
        ("ON", sac.SAC_STATE_ON, True),
        ("evaluation", sac.SAC_STATE_EVALUATION, False),
        ("not_applicable", sac.SAC_STATE_NOT_APPLICABLE, False),
        ("unknown", sac.SAC_STATE_UNKNOWN, False),
        ("garbage", sac.SAC_STATE_UNKNOWN, False),
        ("", sac.SAC_STATE_NOT_APPLICABLE, False),
        (None, sac.SAC_STATE_NOT_APPLICABLE, False),
    ],
)
def test_state_from_host_env(state, raw: str | None, expected: str, blocks: bool) -> None:
    state(raw)
    assert sac.sac_state() == expected
    assert sac.sac_blocks_new_modules() is blocks


def test_prompt_replaces_pip_rule_only_when_sac_is_on(state) -> None:
    state("on")
    rules = get_shell_runtime_rules()
    assert shell_runtime_rules._PIP_RULE not in rules
    assert shell_runtime_rules._SAC_PACKAGE_RULE in rules
    assert "never suggest turning it off" in rules
    for other in ("off", "evaluation", "not_applicable", None):
        state(other)
        rules = get_shell_runtime_rules()
        assert shell_runtime_rules._PIP_RULE in rules, other
        assert shell_runtime_rules._SAC_PACKAGE_RULE not in rules, other


def test_remote_rules_ignore_local_sac_state(state) -> None:
    state("on")
    assert shell_runtime_rules._SAC_PACKAGE_RULE not in get_shell_runtime_rules(remote_workspace=True)


@pytest.mark.parametrize("value", ["off", "on", "evaluation", "not_applicable", None])
def test_explicit_block_markers_are_recognized_in_any_state(state, value: str | None) -> None:
    state(value)
    assert sac.is_sac_block(_PY_BLOCKED_EN)
    assert sac.is_sac_block(_WINERROR)


def test_generic_load_failure_counts_only_when_sac_is_on(state) -> None:
    state("on")
    assert sac.is_sac_block(_PY_BLOCKED_LOCALIZED)
    assert sac.is_sac_block(_NODE_BLOCKED_LOCALIZED)
    for other in ("off", "evaluation", None):
        state(other)
        assert not sac.is_sac_block(_PY_BLOCKED_LOCALIZED), other
        assert not sac.is_sac_block(_NODE_BLOCKED_LOCALIZED), other


def test_unrelated_output_is_left_alone(state) -> None:
    state("on")
    for text in ("ModuleNotFoundError: No module named 'foo'", "[WinError 45510] other", "exit_code: 0"):
        assert not sac.is_sac_block(text), text
        assert sac.with_sac_notice(text) == text


def test_notice_is_appended_once_and_never_suggests_turning_sac_off(state) -> None:
    state(None)
    once = sac.with_sac_notice(_PY_BLOCKED_EN)
    assert once == f"{_PY_BLOCKED_EN}\n{sac.SAC_BLOCKED_NOTICE}"
    assert sac.with_sac_notice(once) == once
    assert sac.SAC_BLOCKED_NOTICE.startswith(f"Error: {sac.SAC_MODULE_BLOCKED}: ")
    assert "Never suggest turning Smart App Control off" in sac.SAC_BLOCKED_NOTICE


def test_shell_result_carries_notice_before_shell_end_line(state) -> None:
    state(None)
    lines = append_shell_end(_PY_BLOCKED_EN, _SHELL_RESULT).splitlines()
    assert lines[-2] == sac.SAC_BLOCKED_NOTICE
    assert lines[-1].startswith(f"[{SHELL_END_LINE_TAG} ")


def test_state_contract_matches_host() -> None:
    source = _RUST_SAC.read_text(encoding="utf-8")
    assert f'SAC_STATE_ENV: &str = "{sac.SAC_STATE_ENV}"' in source
    assert set(re.findall(r'Self::\w+ => "(\w+)"', source)) == sac.SAC_STATES
    assert f'RISK_SAC_BLOCKS_NEW_MODULES: &str = "{RISK_SAC_BLOCKS_NEW_MODULES}"' in source


def test_blocked_code_is_registered() -> None:
    assert f'"{sac.SAC_MODULE_BLOCKED}"' in _RUST_CODES.read_text(encoding="utf-8")
    assert f"`{sac.SAC_MODULE_BLOCKED}`" in _ERROR_DOC.read_text(encoding="utf-8")


def test_risk_code_reaches_frontend_and_zh_copy() -> None:
    assert f'"{RISK_SAC_BLOCKS_NEW_MODULES}"' in _FRONT_RISKS.read_text(encoding="utf-8")
    assert f'"abilityInstall.risk.{RISK_SAC_BLOCKS_NEW_MODULES}"' in _ZH_CHAT.read_text(encoding="utf-8")
