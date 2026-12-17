"""Agent system prompt 只保留稳定的 Skill 检索/路径提示，不承载 Skill 正文。"""

from __future__ import annotations

import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

from app.agent.prompts.modes import ModePromptContext
from app.agent.prompts.modes.agent_mode import _skill_sections
from app.skills.registry import ManagedSkillEntry, SkillMetadata, SkillRegistry
from app.tools.skill_tool import SkillToolInput


def _context(
    registry: SkillRegistry,
    summoned: list[str],
    *,
    active: list[str] | None = None,
    invoked: dict | None = None,
) -> ModePromptContext:
    return ModePromptContext(
        state={
            "explicit_skills": summoned,
            "active_skills": active or [],
            "invoked_skills": invoked or {},
        },  # type: ignore[arg-type]
        tools=[],
        skill_registry=registry,
        build_skill_catalog=lambda _sent: "",
        engine=None,
        system_prompt_override=None,
    )


class SkillSectionsBundledFilesTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = TemporaryDirectory()
        self.root = Path(self._tmp.name) / "demo"
        (self.root / "scripts").mkdir(parents=True)
        (self.root / "SKILL.md").write_text("正文", encoding="utf-8")
        (self.root / "reference.md").write_text("高级用法", encoding="utf-8")
        (self.root / "scripts" / "run.py").write_text("print(1)", encoding="utf-8")

        self.registry = SkillRegistry()
        self.registry.register(
            SkillMetadata(
                name="demo",
                description="带附件的技能",
                instructions="详见 [reference.md](reference.md)。",
                source_path=str(self.root),
            )
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_summoned_skill_body_does_not_enter_system_prompt(self) -> None:
        ctx = _context(self.registry, ["demo"])
        sections, _ = _skill_sections(ctx)

        body = "\n".join(sections)
        self.assertNotIn("## 激活技能: demo", body)
        self.assertNotIn("详见 [reference.md](reference.md)。", body)
        self.assertNotIn("reference.md", body)
        self.assertNotIn("scripts/run.py", body)
        self.assertEqual(ctx.skill_system_chars, 0)
        self.assertEqual(ctx.system_skill_names, set())

    def test_invoked_skill_body_stays_in_tool_history_not_system(self) -> None:
        ctx = _context(
            self.registry,
            [],
            active=["demo"],
            invoked={
                "demo": {
                    "skill_name": "demo",
                    "fingerprint": self.registry.get("demo").dir_hash,
                    "loaded_section_ids": [],
                    "last_used_at": 1.0,
                }
            },
        )
        sections, _ = _skill_sections(ctx)

        body = "\n".join(sections)
        self.assertNotIn("详见 [reference.md]", body)
        self.assertNotIn("<path_activated_skills>", body)
        self.assertEqual(ctx.system_skill_names, set())

    def test_explicit_and_invoked_skill_state_do_not_change_system_sections(self) -> None:
        baseline, _ = _skill_sections(_context(self.registry, []))
        explicit, _ = _skill_sections(_context(self.registry, ["demo"], active=["demo"]))
        invoked, _ = _skill_sections(
            _context(
                self.registry,
                [],
                active=["demo"],
                invoked={
                    "demo": {
                        "skill_name": "demo",
                        "fingerprint": self.registry.get("demo").dir_hash,
                        "loaded_section_ids": [],
                        "last_used_at": 1.0,
                    }
                },
            )
        )

        self.assertEqual(explicit, baseline)
        self.assertEqual(invoked, baseline)

    def test_skill_without_bundled_files_also_stays_out_of_system(self) -> None:
        bare_root = Path(self._tmp.name) / "bare"
        bare_root.mkdir()
        (bare_root / "SKILL.md").write_text("正文", encoding="utf-8")
        registry = SkillRegistry()
        registry.register(
            SkillMetadata(
                name="bare",
                description="没有附件",
                instructions="直接照做即可。",
                source_path=str(bare_root),
            )
        )

        sections, _ = _skill_sections(_context(registry, ["bare"]))

        self.assertNotIn("直接照做即可。", "\n".join(sections))

    def test_missing_skill_dir_does_not_affect_prompt_construction(self) -> None:
        registry = SkillRegistry()
        registry.register(
            SkillMetadata(
                name="gone",
                description="目录已失效",
                instructions="正文仍在。",
                source_path=str(Path(self._tmp.name) / "nowhere"),
            )
        )

        sections, _ = _skill_sections(_context(registry, ["gone"]))

        self.assertNotIn("正文仍在。", "\n".join(sections))

    def test_path_activated_skill_gets_load_hint_without_body_or_description(self) -> None:
        ctx = _context(self.registry, [], active=["demo"])
        sections, _ = _skill_sections(ctx)

        body = "\n".join(sections)
        self.assertIn("<path_activated_skills>", body)
        self.assertIn(
            'demo: call skill(action="load", skill_name="demo", action_name=...)',
            body,
        )
        self.assertNotIn("带附件的技能", body)
        self.assertNotIn("详见 [reference.md]", body)
        self.assertEqual(ctx.skill_system_chars, 0)
        self.assertEqual(ctx.system_skill_names, set())
        SkillToolInput(action="load", skill_name="demo", action_name="加载技能")

    def test_cycle_pipelines_keep_path_activated_skills_out_of_system(self) -> None:
        ctx = replace(_context(self.registry, [], active=["demo"]), cycle_enabled=True)
        sections, _ = _skill_sections(ctx)

        self.assertNotIn("<path_activated_skills>", "\n".join(sections))

    def test_explicit_sealed_skill_never_enters_system_prompt(self) -> None:
        """sealed # 选择由当前 HumanMessage 指示 load，system 不读取正文或追加名称。"""
        self.registry.set_managed(
            [
                ManagedSkillEntry(
                    skill_uuid="11111111-1111-7111-8111-111111111111",
                    version_uuid="22222222-2222-7222-8222-222222222222",
                    installation_uuid="inst-1",
                    name="sealed-demo",
                    description="remote only",
                    public_meta={},
                )
            ]
        )
        ctx = _context(
            self.registry,
            ["sealed-demo"],
            active=["sealed-demo"],
            invoked={
                "sealed-demo": {
                    "skill_name": "sealed-demo",
                    "fingerprint": "",
                    "loaded_section_ids": [],
                    "last_used_at": 1.0,
                }
            },
        )
        sections, _ = _skill_sections(ctx)

        body = "\n".join(sections)
        self.assertNotIn("## 激活技能: sealed-demo", body)
        self.assertNotIn("<path_activated_skills>", body)
        self.assertEqual(ctx.system_skill_names, set())

    def test_explicit_skill_is_not_repeated_in_path_activation_hint(self) -> None:
        sections, _ = _skill_sections(_context(self.registry, ["demo"], active=["demo"]))

        body = "\n".join(sections)
        self.assertNotIn("## 激活技能: demo", body)
        self.assertNotIn("<path_activated_skills>", body)

    def test_explicit_fork_skill_body_never_enters_parent_system_prompt(self) -> None:
        marker = "FORK_BODY_MUST_STAY_PRIVATE"
        self.registry.register(
            SkillMetadata(
                name="fork-demo",
                description="隔离技能",
                instructions=marker,
                context="fork",
                allowed_tools=["memory"],
            )
        )

        sections, _ = _skill_sections(_context(self.registry, ["fork-demo"]))

        self.assertNotIn(marker, "\n".join(sections))

    def test_path_activation_hint_filters_missing_and_disabled_skills(self) -> None:
        disabled = SkillMetadata(
            name="disabled",
            description="不应出现",
            instructions="不应注入",
            enabled=False,
            paths=["**/*.py"],
        )
        self.registry.register(disabled)

        sections, _ = _skill_sections(_context(self.registry, [], active=["missing", "disabled"]))

        self.assertNotIn("<path_activated_skills>", "\n".join(sections))


if __name__ == "__main__":
    unittest.main()
