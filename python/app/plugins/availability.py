"""这台机器开不开放插件，以及不开放时哪些 Skill 不给模型。

开不开放由宿主决定（``src-tauri/src/plugin/availability.rs``），启动 sidecar 时经环境变量 ``STABLEDGE_PLUGINS_OPEN``
传进来（``src-tauri/src/sidecar/launch_env.rs``）。sidecar 不自己判断平台：

- 变量是 ``0``：不开放；
- 变量没有设（单独跑 sidecar、跑测试）或是别的值：按开放处理，和没有这个开关时完全一样。

不开放时宿主那边装、启用、创作预览都进不来，界面入口也藏了；模型这一侧在两处收口：

- 插件的三个工具不注册（``app.api.agent.deps._plugin_tools``），工具列表、延迟工具清单里都没有；
- 教人写插件的内置 Skill、插件自带的 Skill 不进 Skill 目录（:func:`offered_skills`，``app.skills.loader``
  扫完盘过一遍）：模型看不到也加载不了，宿主拉到的 Skill 列表里同样没有。

本模块只 import 标准库，``app.skills.loader`` 可以直接引用。
"""

from __future__ import annotations

import os
from collections.abc import Iterable, Mapping
from typing import Protocol, TypeVar

#: 与宿主 ``plugin::availability::ENV_PLUGINS_OPEN`` 同名；改一边要改另一边。
PLUGINS_OPEN_ENV = "STABLEDGE_PLUGINS_OPEN"
#: 宿主表示「不开放」的取值。
PLUGINS_CLOSED_VALUE = "0"
#: 只对写插件、打包插件有用的内置 Skill。
PLUGIN_AUTHORING_SKILL_NAMES: frozenset[str] = frozenset({"plugin-creator"})
#: 插件自带 Skill 的来源标记（``app.skills.loader._scan_plugin_skills`` 写进 ``SkillMetadata.source``）。
PLUGIN_SKILL_SOURCE = "plugin"


class _Skill(Protocol):
    name: str
    source: str


_SkillT = TypeVar("_SkillT", bound=_Skill)


def plugins_open(environ: Mapping[str, str] | None = None) -> bool:
    """这台机器开不开放插件；``environ`` 缺省读进程环境变量。"""
    return (os.environ if environ is None else environ).get(PLUGINS_OPEN_ENV) != PLUGINS_CLOSED_VALUE


def needs_plugins(skill: _Skill) -> bool:
    """这个 Skill 是不是只在开放插件的机器上才有用。"""
    return skill.name in PLUGIN_AUTHORING_SKILL_NAMES or skill.source == PLUGIN_SKILL_SOURCE


def offered_skills(skills: Iterable[_SkillT], *, plugins_are_open: bool | None = None) -> list[_SkillT]:
    """这台机器上提供的 Skill：开放插件时原样返回，不开放时去掉离不开插件的。

    ``plugins_are_open`` 缺省按 :func:`plugins_open` 取。
    """
    open_here = plugins_open() if plugins_are_open is None else plugins_are_open
    if open_here:
        return list(skills)
    return [skill for skill in skills if not needs_plugins(skill)]
