from __future__ import annotations

from app.skills.registry import ManagedSkillEntry, SkillMetadata, SkillRegistry

SKILL = "11111111-1111-7111-8111-111111111111"


def _entry(**overrides) -> ManagedSkillEntry:
    base = {
        "skill_uuid": SKILL,
        "version_uuid": "22222222-2222-7222-8222-222222222222",
        "installation_uuid": "inst-1",
        "name": "contract-review",
        "description": "审查合同",
        "public_meta": {"description": "来自 public_meta 的描述", "allowed_tools": ["read_file"], "extra_key": 1},
    }
    base.update(overrides)
    return ManagedSkillEntry(**base)


def test_set_managed_replaces_whole_set_and_survives_reload(tmp_path) -> None:
    registry = SkillRegistry()
    assert registry.set_managed([_entry()]) == 1
    managed = registry.get_by_uuid(SKILL.upper())
    assert managed is not None
    assert managed.is_sealed and managed.content_delivery == "dab_protected"
    assert managed.description == "来自 public_meta 的描述"
    assert managed.allowed_tools == ["read_file"]
    assert managed.source == "enterprise_managed"
    assert managed.public_meta["extra_key"] == 1
    assert managed.instructions == "" and managed.source_path == "" and managed.dir_hash == ""

    # reload 只重扫磁盘；managed 条目原样保留（自动重挂）。
    registry.reload(str(tmp_path))
    assert registry.get_by_uuid(SKILL) is not None
    # discover_skills 还会带上包内嵌 builtin，只断言 managed 部分。
    assert [s.name for s in registry.list_all() if s.is_sealed] == ["contract-review"]
    assert [s.name for s in registry.list_enabled() if s.is_sealed] == ["contract-review"]

    # 整集替换：推空集即全部卸下。
    assert registry.set_managed([]) == 0
    assert registry.get_by_uuid(SKILL) is None
    assert registry.list_managed() == []
    assert not any(s.is_sealed for s in registry.list_all())


def test_local_name_wins_and_managed_needs_uuid() -> None:
    registry = SkillRegistry()
    registry.register(SkillMetadata(name="contract-review", description="local"))
    registry.set_managed([_entry()])

    assert registry.get("contract-review").description == "local"
    assert registry.resolve("contract-review", None).description == "local"
    assert registry.resolve("contract-review", SKILL).is_sealed
    assert registry.resolve(None, SKILL).is_sealed
    assert registry.resolve("nope", None) is None
    assert len(registry.list_enabled()) == 2


def test_managed_entry_uses_name_when_public_meta_has_no_override() -> None:
    registry = SkillRegistry()
    registry.set_managed([_entry(public_meta={})])
    skill = registry.get("contract-review")
    assert skill is not None and skill.is_sealed
    assert skill.description == "审查合同"
    assert skill.allowed_tools is None
