"""团队版专有路由登记点：团队版照常挂载，me 形态不挂也不 import。"""

from __future__ import annotations

import json
import sys

import pytest

from app.api import team_routes
from app.flavor import FLAVOR_ENV, FLAVOR_ME


def _collect():
    calls: list[tuple[object, str, list[str]]] = []

    def mount(router, *, domain: str, tags: list[str]) -> None:
        calls.append((router, domain, tags))

    return calls, mount


def test_team_flavor_mounts_registered_routes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(FLAVOR_ENV, raising=False)
    calls, mount = _collect()
    from app.agent.share_context.constants import SHARE_DOMAIN

    assert team_routes.mount_team_routes(mount) == [SHARE_DOMAIN]
    assert [(domain, tags) for _, domain, tags in calls] == [(SHARE_DOMAIN, [SHARE_DOMAIN])]


def test_runtime_modules_cover_routes_and_their_domain_constants() -> None:
    modules = team_routes.team_runtime_modules()
    assert len(modules) == len(set(modules))
    for route in team_routes._TEAM_ROUTES:
        assert route.module in modules and route.constants in modules


def test_self_check_resolves_every_route_and_reports_json(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv(FLAVOR_ENV, raising=False)
    _, mount = _collect()
    mounted = team_routes.mount_team_routes(mount)
    assert team_routes.self_check() == 0
    report = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert report == {"ok": True, "domains": mounted, "failed": {}}


def test_self_check_fails_when_a_registered_module_is_missing(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    known = team_routes._TEAM_ROUTES[0]
    missing = team_routes.TeamRoute("app.api.no_such_team_routes", known.constants, known.domain_attr)
    monkeypatch.setattr(team_routes, "_TEAM_ROUTES", (*team_routes._TEAM_ROUTES, missing))
    assert team_routes.self_check() == 1
    report = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert report["ok"] is False
    assert list(report["failed"]) == ["app.api.no_such_team_routes"]
    assert report["failed"]["app.api.no_such_team_routes"].startswith("ModuleNotFoundError")


def test_me_flavor_mounts_and_imports_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)
    for module in team_routes.team_route_modules():
        monkeypatch.delitem(sys.modules, module, raising=False)
    calls, mount = _collect()

    assert team_routes.mount_team_routes(mount) == []
    assert calls == []
    assert not any(module in sys.modules for module in team_routes.team_route_modules())
