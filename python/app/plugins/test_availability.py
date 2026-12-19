"""不开放插件的机器上，模型这一侧拿不到插件工具，也看不到离不开插件的 Skill。

开不开放由宿主经环境变量告知。没有这个变量时（单独跑 sidecar、跑测试，以及开关上线前的所有行为）必须和
加开关之前完全一样，所以每一条「不开放」的用例旁边都有一条「没设变量」的对照。
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from app.api.agent.deps import _get_base_tools
from app.plugins.availability import (
    PLUGIN_AUTHORING_SKILL_NAMES,
    PLUGIN_SKILL_SOURCE,
    PLUGINS_CLOSED_VALUE,
    PLUGINS_OPEN_ENV,
    needs_plugins,
    offered_skills,
    plugins_open,
)
from app.plugins.pack_constants import PLUGIN_PACK_TOOL_NAME
from app.skills.loader import discover_skills
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME

PLUGIN_TOOL_NAMES = {PLUGIN_WORKSPACE_TOOL_NAME, PLUGIN_WORKER_TOOL_NAME, PLUGIN_PACK_TOOL_NAME}
AUTHORING_SKILL = "plugin-creator"
MOUNTED_PLUGIN_ID = "com.example.board"
MOUNTED_SKILL = f"plugin.{MOUNTED_PLUGIN_ID}"
ORDINARY_SKILL = "echo"
HOST_OPEN_VALUE = "1"
SKILL_MD = "---\nname: {name}\ndescription: d for {name}\n---\n\nbody\n"


@pytest.fixture
def plugins_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(PLUGINS_OPEN_ENV, PLUGINS_CLOSED_VALUE)


@pytest.fixture
def plugins_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(PLUGINS_OPEN_ENV, raising=False)


def _write_skill(directory: Path, name: str) -> None:
    directory.mkdir(parents=True)
    (directory / "SKILL.md").write_text(SKILL_MD.format(name=name), encoding="utf-8")


def _skills_dir_with_a_mounted_plugin(root: Path) -> Path:
    """一份数据目录：用户自己的一个普通 Skill，加一个已启用插件自带的 Skill。"""
    _write_skill(root / "user" / ORDINARY_SKILL, ORDINARY_SKILL)
    _write_skill(root / "plugins" / MOUNTED_PLUGIN_ID, MOUNTED_SKILL)
    (root / "plugins" / f".{MOUNTED_PLUGIN_ID}.enabled").write_text("enabled\n", encoding="utf-8")
    return root


def _tool_names() -> set[str]:
    return {tool.name for tool in _get_base_tools()}


def _skill_names(root: Path) -> set[str]:
    return {skill.name for skill in discover_skills(str(root))}


# ---- 宿主怎么说 ----


def test_the_names_agreed_with_the_host_are_locked() -> None:
    # 宿主一侧是 `plugin::availability::ENV_PLUGINS_OPEN` 和它的两个取值。
    assert PLUGINS_OPEN_ENV == "STABLEDGE_PLUGINS_OPEN"
    assert PLUGINS_CLOSED_VALUE == "0"


def test_only_the_closed_value_closes_plugins() -> None:
    assert not plugins_open({PLUGINS_OPEN_ENV: PLUGINS_CLOSED_VALUE})
    assert plugins_open({PLUGINS_OPEN_ENV: HOST_OPEN_VALUE})
    assert plugins_open({})
    # 认不出的值按开放：宿主没明说不开放，就不动现有行为。
    assert plugins_open({PLUGINS_OPEN_ENV: ""})
    assert plugins_open({PLUGINS_OPEN_ENV: "false"})


def test_reads_the_process_environment_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(PLUGINS_OPEN_ENV, PLUGINS_CLOSED_VALUE)
    assert not plugins_open()
    monkeypatch.setenv(PLUGINS_OPEN_ENV, HOST_OPEN_VALUE)
    assert plugins_open()
    monkeypatch.delenv(PLUGINS_OPEN_ENV)
    assert plugins_open()


# ---- 工具 ----


def test_plugin_tools_are_not_registered_where_plugins_are_closed(plugins_closed: None) -> None:
    assert _tool_names().isdisjoint(PLUGIN_TOOL_NAMES)


def test_plugin_tools_stay_registered_without_the_switch(plugins_unset: None) -> None:
    assert PLUGIN_TOOL_NAMES <= _tool_names()


def test_closing_plugins_removes_nothing_else_and_keeps_the_order(monkeypatch: pytest.MonkeyPatch) -> None:
    # 工具顺序进了模型请求的缓存前缀：开放时一个字节都不能变，不开放时只少这三个。
    monkeypatch.delenv(PLUGINS_OPEN_ENV, raising=False)
    with_plugins = [tool.name for tool in _get_base_tools()]
    monkeypatch.setenv(PLUGINS_OPEN_ENV, PLUGINS_CLOSED_VALUE)
    without_plugins = [tool.name for tool in _get_base_tools()]
    assert without_plugins == [name for name in with_plugins if name not in PLUGIN_TOOL_NAMES]
    monkeypatch.setenv(PLUGINS_OPEN_ENV, HOST_OPEN_VALUE)
    assert [tool.name for tool in _get_base_tools()] == with_plugins


# ---- Skill ----


def test_which_skills_need_plugins() -> None:
    assert AUTHORING_SKILL in PLUGIN_AUTHORING_SKILL_NAMES
    assert needs_plugins(SimpleNamespace(name=AUTHORING_SKILL, source="agent"))
    assert needs_plugins(SimpleNamespace(name=MOUNTED_SKILL, source=PLUGIN_SKILL_SOURCE))
    assert not needs_plugins(SimpleNamespace(name=ORDINARY_SKILL, source="agent"))


def test_offered_skills_only_drops_plugin_skills_when_closed() -> None:
    skills = [
        SimpleNamespace(name=ORDINARY_SKILL, source="agent"),
        SimpleNamespace(name=AUTHORING_SKILL, source="agent"),
        SimpleNamespace(name=MOUNTED_SKILL, source=PLUGIN_SKILL_SOURCE),
    ]
    assert offered_skills(skills, plugins_are_open=True) == skills
    assert offered_skills(skills, plugins_are_open=False) == skills[:1]


def test_plugin_skills_are_not_discovered_where_plugins_are_closed(tmp_path: Path, plugins_closed: None) -> None:
    names = _skill_names(_skills_dir_with_a_mounted_plugin(tmp_path))
    # 内置的写插件 Skill、整份拷来的数据目录里已启用插件自带的 Skill，都不进目录。
    assert AUTHORING_SKILL not in names
    assert MOUNTED_SKILL not in names
    assert ORDINARY_SKILL in names


def test_plugin_skills_stay_discovered_without_the_switch(tmp_path: Path, plugins_unset: None) -> None:
    names = _skill_names(_skills_dir_with_a_mounted_plugin(tmp_path))
    assert {AUTHORING_SKILL, MOUNTED_SKILL, ORDINARY_SKILL} <= names


def test_closing_plugins_hides_no_other_builtin_skill(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(PLUGINS_OPEN_ENV, raising=False)
    with_plugins = _skill_names(tmp_path)
    monkeypatch.setenv(PLUGINS_OPEN_ENV, PLUGINS_CLOSED_VALUE)
    assert with_plugins - _skill_names(tmp_path) == {AUTHORING_SKILL}
