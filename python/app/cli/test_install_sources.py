"""cli_install 的可用来源清单：环境变量的三种情况、随来源变化的文字、与宿主和前端常量同值。"""

from __future__ import annotations

import logging
import re
from pathlib import Path

import pytest

from app.cli.install_constants import (
    CLI_INSTALL_DEFAULT_SOURCES,
    CLI_INSTALL_KNOWN_SOURCES,
    CLI_INSTALL_SOURCES_ENV,
    CLI_INSTALL_SOURCES_SEPARATOR,
    SOURCE_NPM,
    SOURCE_PIP,
    SOURCE_SYSTEM,
    SOURCE_WINGET,
)
from app.cli.install_sources import available_sources, deferred_summary, package_description, tool_description
from app.install_approval.constants import CLI_RISKS, SOURCE_CONFIG, SOURCES

_ROOT = Path(__file__).resolve().parents[3]
_RUST_STR_CONST = re.compile(r'^pub const (\w+): &str = "([^"]*)";$', re.MULTILINE)
_TS_STR_CONST = re.compile(r'^export const (\w+) = "([^"]*)";$', re.MULTILINE)
_TS_INSTALL_SOURCES = re.compile(r"^export const INSTALL_SOURCES = \[([^\]]*)\] as const;$", re.MULTILINE)
_HOST_SOURCE_PREFIX = "SOURCE_"
_RISK_PREFIX = "RISK_"
#: 缺省三个来源时的原文：这几句是给模型看的，改动要有意识地改这里。多了别的来源也不能让它变。
_FULL_DESCRIPTION = (
    "Install a command-line tool on this Windows computer with winget, npm (global, or register an npx "
    "on-demand CLI) or pip, and register it in Abilities › CLI. Always call action='preview' first with "
    "name, source and package; then call action='commit' with the returned preview_token, which asks the "
    "user to approve. Registered CLIs start disabled until the user enables them."
)
_FULL_PACKAGE = (
    "For preview: the registry package id, e.g. 'GitHub.cli' (winget), 'typescript' or '@scope/tool@1.2.3' "
    "(npm), 'httpie' (pip). For npm_mode='npx' it must be '<package>@<x.y.z>'. No paths, URLs or user/repo."
)
_FULL_SUMMARY = "install a CLI with winget, npm or pip and register it (preview, then commit after user approval)"
_TWO = (SOURCE_NPM, SOURCE_PIP)
_TWO_SUMMARY = "install a CLI with npm or pip and register it (preview, then commit after user approval)"
_PIP_ONLY_PACKAGE = "For preview: the registry package id, e.g. 'httpie' (pip). No paths, URLs or user/repo."
_WITH_SYSTEM = (SOURCE_NPM, SOURCE_PIP, SOURCE_SYSTEM)
_WITH_SYSTEM_SUMMARY = (
    "install a CLI with npm, pip or the system package manager and register it "
    "(preview, then commit after user approval)"
)


def _env(value: str) -> dict[str, str]:
    return {CLI_INSTALL_SOURCES_ENV: value}


def test_missing_variable_means_the_default_sources() -> None:
    assert available_sources({}) == CLI_INSTALL_DEFAULT_SOURCES == (SOURCE_WINGET, SOURCE_NPM, SOURCE_PIP)
    # 宿主给的清单正好是这三个时，结果和没给一样。
    assert available_sources(_env("winget,npm,pip")) == CLI_INSTALL_DEFAULT_SOURCES
    assert CLI_INSTALL_KNOWN_SOURCES == (*CLI_INSTALL_DEFAULT_SOURCES, SOURCE_SYSTEM)


def test_empty_variable_means_no_source() -> None:
    assert available_sources(_env("")) == ()


def test_listed_sources_keep_the_known_order_and_drop_unknown_names() -> None:
    assert available_sources(_env("pip,npm")) == _TWO
    assert available_sources(_env(" npm , apt ,pip")) == _TWO
    assert available_sources(_env("apt")) == ()
    assert available_sources(_env("system,pip,npm")) == _WITH_SYSTEM


def test_unknown_names_are_logged_not_raised(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="app.cli.install_sources"):
        assert available_sources(_env("npm,brew,pip,,snap")) == _TWO
    # 比文字不比 args：日志脱敏一旦在同一个进程里装上，会把 args 并进文字再清空。
    messages = [record.getMessage() for record in caplog.records]
    assert len(messages) == 1
    assert str(["brew", "snap"]) in messages[0]
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="app.cli.install_sources"):
        assert available_sources(_env("npm,pip,system")) == _WITH_SYSTEM
        assert available_sources(_env("")) == ()
    assert caplog.records == []


def test_default_sources_text_is_unchanged() -> None:
    assert tool_description(CLI_INSTALL_DEFAULT_SOURCES, "Windows") == _FULL_DESCRIPTION
    assert package_description(CLI_INSTALL_DEFAULT_SOURCES) == _FULL_PACKAGE
    assert deferred_summary(CLI_INSTALL_DEFAULT_SOURCES) == _FULL_SUMMARY
    for text in (_FULL_DESCRIPTION, _FULL_PACKAGE, _FULL_SUMMARY):
        assert SOURCE_SYSTEM not in text


def test_system_source_adds_its_own_sentences() -> None:
    """有系统包管理器来源时，在没有它的那份文字上只多出它自己的短语和规则：管理员密码要在电脑上输、开始后不能取消。"""
    description = tool_description(_WITH_SYSTEM, "Linux")
    assert description.startswith(
        "Install a command-line tool on this Linux computer with npm (global, or register an npx on-demand CLI), "
        "pip or the system package manager (source='system'), and register it in Abilities › CLI. "
    )
    assert description.endswith(
        "enables them. source='system' installs a system package as administrator: after approval the system "
        "shows a password prompt on this computer's screen, so someone has to be at the computer to enter the "
        "administrator password, and the install cannot be cancelled once it has started."
    )
    assert package_description(_WITH_SYSTEM) == (
        "For preview: the registry package id, e.g. 'typescript' or '@scope/tool@1.2.3' (npm), 'httpie' (pip), "
        "'ripgrep' (system). For npm_mode='npx' it must be '<package>@<x.y.z>'. For source='system' it must be "
        "one plain package name, without a version. No paths, URLs or user/repo."
    )
    assert deferred_summary(_WITH_SYSTEM) == _WITH_SYSTEM_SUMMARY
    assert not tool_description(_TWO, "Linux").endswith("started.")


def test_text_only_names_the_available_sources() -> None:
    description = tool_description(_TWO, "Linux")
    assert description.startswith(
        "Install a command-line tool on this Linux computer with npm (global, or register an npx on-demand CLI) "
        "or pip, and register it in Abilities › CLI. "
    )
    package = package_description(_TWO)
    assert package == (
        "For preview: the registry package id, e.g. 'typescript' or '@scope/tool@1.2.3' (npm), 'httpie' (pip). "
        "For npm_mode='npx' it must be '<package>@<x.y.z>'. No paths, URLs or user/repo."
    )
    assert deferred_summary(_TWO) == _TWO_SUMMARY
    for text in (description, package, _TWO_SUMMARY):
        assert SOURCE_WINGET not in text


def test_single_source_and_unknown_system_name() -> None:
    only_pip = (SOURCE_PIP,)
    assert tool_description(only_pip, "").startswith("Install a command-line tool on this computer with pip, and ")
    assert package_description(only_pip) == _PIP_ONLY_PACKAGE
    # 没有可用来源时工具不提供；延迟工具清单里那句话按缺省来源写。
    assert deferred_summary(()) == _FULL_SUMMARY


def test_env_name_and_separator_match_the_host() -> None:
    source = (_ROOT / "src-tauri/src/cli/install/platform.rs").read_text(encoding="utf-8")
    constants = dict(_RUST_STR_CONST.findall(source))
    assert constants["ENV_CLI_INSTALL_SOURCES"] == CLI_INSTALL_SOURCES_ENV
    assert constants["CLI_INSTALL_SOURCES_SEPARATOR"] == CLI_INSTALL_SOURCES_SEPARATOR


def _prefixed(constants: dict[str, str], prefix: str) -> set[str]:
    return {value for name, value in constants.items() if name.startswith(prefix)}


def test_source_names_and_risk_codes_match_the_host_and_the_card() -> None:
    """来源名、CLI 风险码三处同值：宿主 ``constants.rs``、sidecar、前端审批卡（少一个，卡片就会退回通用样式或显示「未知风险」）。"""
    host = dict(_RUST_STR_CONST.findall((_ROOT / "src-tauri/src/cli/install/constants.rs").read_text(encoding="utf-8")))
    assert _prefixed(host, _HOST_SOURCE_PREFIX) == set(CLI_INSTALL_KNOWN_SOURCES)
    assert _prefixed(host, _RISK_PREFIX) == CLI_RISKS
    assert set(CLI_INSTALL_KNOWN_SOURCES) == SOURCES - {SOURCE_CONFIG}

    card = (_ROOT / "src/features/abilities/install-approval/constants.ts").read_text(encoding="utf-8")
    listed = _TS_INSTALL_SOURCES.search(card)
    assert listed is not None
    assert {name.strip().strip('"') for name in listed.group(1).split(",")} == SOURCES
    assert _prefixed(dict(_TS_STR_CONST.findall(card)), _RISK_PREFIX) >= CLI_RISKS
