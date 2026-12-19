"""「Skill 脚本不能监听」这一项：宿主怎么说、没说时文字不变、说了时只多一句。"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.tools.skill_script_listen import (
    NETWORK_HOSTS_FIELD,
    NO_LISTEN_NOTE,
    SCRIPT_NO_LISTEN_DECLARED,
    SCRIPT_NO_LISTEN_ENV,
    scripts_cannot_listen,
    with_listen_note,
)
from app.tools.skill_tool import SkillTool, SkillToolInput

_ROOT = Path(__file__).resolve().parents[3]
_HOST_FILE = "src-tauri/src/sidecar/launch_env.rs"
_RUST_STR_CONST = re.compile(r'^const (\w+): &str = "([^"]*)";$', re.MULTILINE)
_HOST_NOT_DECLARED = "0"
#: 没有这一项时 `network_hosts` 的原文：这是给模型看的，Windows、macOS 上必须一直是它。改动要有意识地改这里。
_ORIGINAL_NETWORK_HOSTS = (
    "Optional, compatibility only: scripts can always reach any https website (including intranet, any port) "
    "and local services. Non-empty means the run needs network (fail instead of running offline if the network "
    "helper is not ready). Omit to use Skill declarations."
)
_NOTE = (
    "On this computer scripts cannot listen for incoming connections: listen() on a TCP port or a Unix socket "
    'fails with "Operation not permitted". Do not retry; if a script has to run a server, tell the user it '
    "cannot run here."
)


# ---- 宿主怎么说 ----


def test_the_names_agreed_with_the_host_are_locked() -> None:
    assert SCRIPT_NO_LISTEN_ENV == "STABLEDGE_SKILL_SCRIPT_NO_LISTEN"
    assert SCRIPT_NO_LISTEN_DECLARED == "1"
    assert NO_LISTEN_NOTE == _NOTE


def test_the_names_match_the_host_source() -> None:
    # 读不到宿主源码就失败，不跳过：两边对不上时模型看不到这句话，而且不报错。
    constants = dict(_RUST_STR_CONST.findall((_ROOT / _HOST_FILE).read_text(encoding="utf-8")))
    assert constants["ENV_SKILL_SCRIPT_NO_LISTEN"] == SCRIPT_NO_LISTEN_ENV
    assert constants["SCRIPT_NO_LISTEN_DECLARED"] == SCRIPT_NO_LISTEN_DECLARED
    assert constants["SCRIPT_NO_LISTEN_NOT_DECLARED"] == _HOST_NOT_DECLARED


def test_only_the_declared_value_counts() -> None:
    assert scripts_cannot_listen({SCRIPT_NO_LISTEN_ENV: SCRIPT_NO_LISTEN_DECLARED})
    assert not scripts_cannot_listen({})
    assert not scripts_cannot_listen({SCRIPT_NO_LISTEN_ENV: _HOST_NOT_DECLARED})
    # 认不出的值按没说：宿主没明说，就不动现有文字。
    for other in ("", "true", "yes", " 1", "11"):
        assert not scripts_cannot_listen({SCRIPT_NO_LISTEN_ENV: other})


def test_a_given_environ_wins_over_the_process_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(SCRIPT_NO_LISTEN_ENV, SCRIPT_NO_LISTEN_DECLARED)
    assert scripts_cannot_listen()
    assert not scripts_cannot_listen({})
    monkeypatch.delenv(SCRIPT_NO_LISTEN_ENV)
    assert not scripts_cannot_listen()
    assert scripts_cannot_listen({SCRIPT_NO_LISTEN_ENV: SCRIPT_NO_LISTEN_DECLARED})


# ---- 没说：一个字不变 ----


def test_without_the_declaration_the_schema_is_the_original_class() -> None:
    assert with_listen_note(SkillToolInput, False) is SkillToolInput
    assert SkillToolInput.model_fields[NETWORK_HOSTS_FIELD].description == _ORIGINAL_NETWORK_HOSTS


def test_the_tool_uses_the_schema_for_this_process() -> None:
    schema = SkillTool.model_fields["args_schema"].default
    assert (schema is SkillToolInput) == (not scripts_cannot_listen())


# ---- 说了：只多一句 ----


def test_with_the_declaration_only_the_network_hosts_text_grows() -> None:
    noted = with_listen_note(SkillToolInput, True)
    assert noted is not SkillToolInput
    assert noted.__name__ == SkillToolInput.__name__
    assert list(noted.model_fields) == list(SkillToolInput.model_fields)
    for name, original in SkillToolInput.model_fields.items():
        field = noted.model_fields[name]
        assert field.annotation == original.annotation
        assert field.is_required() == original.is_required()
        if name != NETWORK_HOSTS_FIELD:
            assert field.description == original.description
    assert noted.model_fields[NETWORK_HOSTS_FIELD].description == f"{_ORIGINAL_NETWORK_HOSTS} {_NOTE}"
    # 原来的类没被改到。
    assert SkillToolInput.model_fields[NETWORK_HOSTS_FIELD].description == _ORIGINAL_NETWORK_HOSTS


def test_with_the_declaration_the_json_schema_differs_in_that_one_text() -> None:
    before = SkillToolInput.model_json_schema()
    after = with_listen_note(SkillToolInput, True).model_json_schema()
    assert list(after["properties"]) == list(before["properties"])
    assert after["properties"][NETWORK_HOSTS_FIELD].pop("description").endswith(_NOTE)
    before["properties"][NETWORK_HOSTS_FIELD].pop("description")
    assert after == before


def test_with_the_declaration_the_input_checks_still_run() -> None:
    noted = with_listen_note(SkillToolInput, True)
    # 字符串形式的数组照样解开（原类上的 `decode_json_array`）。
    parsed = noted(action_name="x", argv='["a b", "&&"]', network_hosts='["api.example.com"]')
    assert parsed.argv == ["a b", "&&"]
    assert parsed.network_hosts == ["api.example.com"]
    assert noted(action_name="x", network_hosts="[]").network_hosts == []
    assert noted(action_name="x").network_hosts is None
    with pytest.raises(ValueError):
        noted(action_name="x", timeout_seconds=301)
