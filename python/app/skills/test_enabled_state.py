"""宿主停用名单：reload 后保持停用 + 批量接口 replace / patch / 空名单 / 未知名字。"""

from __future__ import annotations

import asyncio
from pathlib import Path

from app.api import skill_routes
from app.skills.enabled_state import SkillEnabledStateRequest, apply_enabled_state
from app.skills.registry import SkillMetadata, SkillRegistry


def _write_skill(root: Path, name: str, paths: str = "") -> None:
    skill_dir = root / "user" / name
    skill_dir.mkdir(parents=True)
    extra = f"paths:\n  - '{paths}'\n" if paths else ""
    (skill_dir / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: demo skill {name}\n{extra}---\n\nbody\n",
        encoding="utf-8",
    )


def _registry(tmp_path: Path) -> SkillRegistry:
    _write_skill(tmp_path, "alpha")
    _write_skill(tmp_path, "beta")
    _write_skill(tmp_path, "gamma", paths="**/*.docx")
    registry = SkillRegistry()
    registry.reload(str(tmp_path))
    return registry


def _enabled_names(registry: SkillRegistry) -> set[str]:
    return {skill.name for skill in registry.list_enabled()}


def test_reload_keeps_host_disabled_skills_disabled(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    assert {"alpha", "beta", "gamma"} <= _enabled_names(registry)

    apply_enabled_state(registry, SkillEnabledStateRequest(disabled=["alpha", "gamma"]))
    assert _enabled_names(registry) & {"alpha", "gamma"} == set()

    registry.reload(str(tmp_path))
    assert "alpha" not in _enabled_names(registry)
    assert "gamma" not in _enabled_names(registry)
    assert "beta" in _enabled_names(registry)
    assert registry.get("alpha").enabled is False
    assert registry.check_conditional_paths(["a.docx"]) == []
    assert all(s.name != "alpha" for s in registry.search_skills("alpha"))


def test_single_toggle_survives_reload(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    registry.toggle("beta", False)
    registry.reload(str(tmp_path))
    assert registry.get("beta").enabled is False

    registry.toggle("beta", True)
    registry.reload(str(tmp_path))
    assert registry.get("beta").enabled is True


def test_replace_success_returns_sorted_names(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    result = apply_enabled_state(registry, SkillEnabledStateRequest(disabled=["beta", " alpha "]))
    assert result.mode == "replace"
    assert result.disabled == ["alpha", "beta"]
    assert result.unknown == []
    assert _enabled_names(registry) & {"alpha", "beta"} == set()


def test_replace_with_empty_list_reenables_everything(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    apply_enabled_state(registry, SkillEnabledStateRequest(disabled=["alpha", "beta"]))

    result = apply_enabled_state(registry, SkillEnabledStateRequest(disabled=[]))
    assert result.disabled == []
    assert result.unknown == []
    assert {"alpha", "beta", "gamma"} <= _enabled_names(registry)


def test_unknown_names_are_reported_and_applied_once_loaded(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    result = apply_enabled_state(registry, SkillEnabledStateRequest(disabled=["alpha", "later-skill"]))
    assert result.disabled == ["alpha", "later-skill"]
    assert result.unknown == ["later-skill"]

    _write_skill(tmp_path, "later-skill")
    registry.reload(str(tmp_path))
    assert registry.get("later-skill").enabled is False


def test_patch_only_touches_listed_names(tmp_path: Path) -> None:
    registry = _registry(tmp_path)
    apply_enabled_state(registry, SkillEnabledStateRequest(disabled=["alpha"]))

    result = apply_enabled_state(
        registry,
        SkillEnabledStateRequest(mode="patch", disabled=["beta"], enabled=["alpha", "ghost"]),
    )
    assert result.mode == "patch"
    assert result.disabled == ["beta"]
    assert result.unknown == ["ghost"]
    assert registry.get("alpha").enabled is True
    assert registry.get("beta").enabled is False


def test_register_applies_host_disabled_without_reload() -> None:
    registry = SkillRegistry()
    registry.set_host_disabled({"solo"})
    registry.register(SkillMetadata(name="solo", description="solo"))
    assert registry.get("solo").enabled is False


def test_route_returns_envelope(tmp_path: Path, monkeypatch) -> None:
    registry = _registry(tmp_path)
    monkeypatch.setattr(skill_routes, "get_shared_registry", lambda: registry)
    request = SkillEnabledStateRequest(disabled=["alpha", "nope"])
    response = asyncio.run(skill_routes.set_skill_enabled_state(request))
    assert response.success is True
    assert response.data.disabled == ["alpha", "nope"]
    assert response.data.unknown == ["nope"]
    assert registry.get("alpha").enabled is False
