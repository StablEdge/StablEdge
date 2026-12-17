"""团队版专有路由的登记点（StablEdge Me D12「Python 注册表」）。

被剥模块（同事转发摘要等，清单见 ``export/me-strip.list``）只允许在这里被 import；me 形态不挂载、也不 import，
导出开源树时这些模块整块删掉，本文件换成 :func:`mount_team_routes` 什么都不做的版本（替身还要保留
:data:`TEAM_SELF_CHECK_FLAG`、:func:`self_check`：``main.py`` 入口要用）。
新增条目：在 :data:`_TEAM_ROUTES` 里加一项（路由模块、域名常量所在模块和常量名），调用方不再自己 import。

这些模块都按字符串 import，PyInstaller 的静态分析看不到。团队形态出包时 ``build.py`` 按
:func:`team_runtime_modules` 加 ``--hidden-import``，打完再用冻结产物跑一遍 :func:`self_check`，缺了就让构建失败。
"""

from __future__ import annotations

import importlib
import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from app.flavor import is_me_build

Mount = Callable[..., None]

#: 冻结产物自检参数：``agent-sidecar --self-check-team-routes``，在接管管道之前分流（见 ``main.py``）。
TEAM_SELF_CHECK_FLAG = "--self-check-team-routes"


@dataclass(frozen=True)
class TeamRoute:
    #: 带 ``router`` 的路由模块。
    module: str
    #: 域名常量所在模块（在被剥模块自己的 constants 里，所以也按字符串 import）。
    constants: str
    domain_attr: str


_TEAM_ROUTES: tuple[TeamRoute, ...] = (
    TeamRoute("app.api.share_summary_routes", "app.agent.share_context.constants", "SHARE_DOMAIN"),
)


def team_route_modules() -> tuple[str, ...]:
    """登记的团队版路由模块（导出扫描与测试用）。"""
    return tuple(route.module for route in _TEAM_ROUTES)


def team_runtime_modules() -> tuple[str, ...]:
    """挂载时按字符串 import 的全部模块（路由 + 域名常量），去重保序；``build.py`` 据此加隐式导入。"""
    modules: list[str] = []
    for route in _TEAM_ROUTES:
        for module in (route.module, route.constants):
            if module not in modules:
                modules.append(module)
    return tuple(modules)


def _resolve(route: TeamRoute) -> tuple[Any, str]:
    module: Any = importlib.import_module(route.module)
    domain = getattr(importlib.import_module(route.constants), route.domain_attr)
    return module.router, domain


def mount_team_routes(mount: Mount) -> list[str]:
    """团队版挂上登记的路由，返回挂上的域名；me 形态什么都不 import，返回空列表。"""
    if is_me_build():
        return []
    mounted: list[str] = []
    for route in _TEAM_ROUTES:
        router, domain = _resolve(route)
        mount(router, domain=domain, tags=[domain])
        mounted.append(domain)
    return mounted


def self_check() -> int:
    """逐条做一遍挂载前的解析（import 路由和常量、取 router 和域名），不挂载。

    最后一行打印 JSON 报告（``{"ok": true, ...}``），全部成功返回 0，否则返回 1。
    """
    failed: dict[str, str] = {}
    domains: list[str] = []
    for route in _TEAM_ROUTES:
        try:
            _, domain = _resolve(route)
        except Exception as exc:  # noqa: BLE001 — 自检要把每一条的失败原因都报出来
            failed[route.module] = f"{type(exc).__name__}: {exc}"
        else:
            domains.append(domain)
    print(json.dumps({"ok": not failed, "domains": domains, "failed": failed}, ensure_ascii=False))
    return 0 if not failed else 1
