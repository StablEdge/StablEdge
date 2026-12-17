"""P10-4 unit tests for the SKILL.md loader.

Locks the parsing rules and discovery precedence used by the runtime to
mount agent skills. These behaviours are user-visible: a regression that
silently drops a skill (or surfaces two with the same name) shows up as a
broken /skills route, not as a clean error.
"""

from __future__ import annotations

import textwrap
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from app.skills.loader import (
    SKILL_DIAG_DUPLICATE_NAME,
    SKILL_DIAG_METADATA_INVALID,
    SKILL_DIAG_NAME_MISSING,
    SKILL_DIAG_NO_FRONTMATTER,
    SKILL_DIAG_PLUGIN_DISABLED,
    SKILL_DIAG_YAML_INVALID,
    compute_dir_hash,
    discover_skills,
    discover_skills_with_diagnostics,
    explain_skill_md,
    load_skill_body,
    parse_skill_full,
    parse_skill_md,
    parse_skill_metadata,
)

# 与宿主 Rust `commands::skills::db::compute_dir_hash` 共用的 fixture 常量：
# 目录含 SKILL.md=b"alpha" 与 nested/b.txt=b"beta"，按相对路径升序喂入
# "relpath\\0content\\0"。两侧测试断言同一常量，任一侧算法漂移即失败。
# 对应 Rust 测试：db.rs::tests::compute_dir_hash_matches_cross_language_fixture。
_FIXTURE_HASH = "4001bfa7a19b4f54ea21bb9d4b18868c375249d132e829cdb6780ff217c63ee3"


def _skill_md(meta_block: str, body: str = "") -> str:
    return f"---\n{meta_block.strip()}\n---\n{body}"


class ParseSkillMetadataTests(unittest.TestCase):
    def test_parses_minimum_valid_frontmatter(self) -> None:
        content = _skill_md("name: hello\ndescription: greet")
        meta = parse_skill_metadata(content)
        self.assertIsNotNone(meta)
        assert meta is not None
        self.assertEqual(meta.name, "hello")
        self.assertEqual(meta.description, "greet")
        self.assertEqual(meta.context, "inline")
        # Level-1 parse leaves instructions empty.
        self.assertEqual(meta.instructions, "")

    def test_returns_none_when_no_frontmatter_block(self) -> None:
        self.assertIsNone(parse_skill_metadata("just a markdown body, no fence"))

    def test_returns_none_when_name_missing(self) -> None:
        # YAML parses fine but the `name` field is required.
        self.assertIsNone(parse_skill_metadata(_skill_md("description: only")))

    def test_rejects_names_outside_host_safe_skill_name_contract(self) -> None:
        for name in ['bad"name', "bad/name", "bad</path_activated_skills>", ".."]:
            with self.subTest(name=name):
                content = _skill_md(f"name: {name!r}\ndescription: unsafe")
                self.assertIsNone(parse_skill_metadata(content))

        accepted = parse_skill_metadata(_skill_md("name: My Skill\ndescription: safe"))
        self.assertIsNotNone(accepted)
        assert accepted is not None
        self.assertEqual(accepted.name, "My Skill")

    def test_returns_none_when_yaml_is_invalid(self) -> None:
        # Tab-indented mapping value is invalid YAML.
        self.assertIsNone(parse_skill_metadata("---\n: : :\n---\n"))

    def test_accepts_cursor_compatible_unquoted_colon_in_description(self) -> None:
        descriptions = [
            (
                "assess-enterprise-data-foundation",
                "Run stage one of the enterprise AI classroom workflow: accept ordinary company materials",
            ),
            (
                "map-enterprise-three-flows",
                "Run stage two of the enterprise AI classroom workflow: explicitly map one core operating chain",
            ),
            (
                "build-enterprise-cockpit",
                "Run stage three of the enterprise AI classroom workflow: explicitly build an offline cockpit",
            ),
        ]
        for name, description in descriptions:
            with self.subTest(name=name):
                meta = parse_skill_metadata(_skill_md(f"name: {name}\ndescription: {description}"))
                self.assertIsNotNone(meta)
                assert meta is not None
                self.assertEqual(meta.description, description)

    def test_cursor_compatibility_does_not_relax_other_invalid_yaml(self) -> None:
        content = _skill_md("name: demo\ndescription: workflow: accept ordinary files\npaths: [unterminated")
        self.assertIsNone(parse_skill_metadata(content))

    def test_cursor_compatibility_rejects_malformed_quoted_description(self) -> None:
        content = _skill_md('name: demo\ndescription: "workflow: accept ordinary files')
        self.assertIsNone(parse_skill_metadata(content))

    def test_paths_accepts_string_or_list(self) -> None:
        meta_list = parse_skill_metadata(_skill_md("name: a\ndescription: d\npaths:\n  - foo/**\n  - bar/*.md"))
        meta_str = parse_skill_metadata(_skill_md("name: b\ndescription: d\npaths: foo/**"))
        assert meta_list is not None and meta_str is not None
        self.assertEqual(meta_list.paths, ["foo/**", "bar/*.md"])
        self.assertEqual(meta_str.paths, ["foo/**"])

    def test_unknown_context_value_falls_back_to_inline(self) -> None:
        meta = parse_skill_metadata(_skill_md("name: a\ndescription: d\ncontext: weird"))
        assert meta is not None
        self.assertEqual(meta.context, "inline")

    def test_known_context_values_pass_through(self) -> None:
        for ctx in ("inline", "fork"):
            meta = parse_skill_metadata(_skill_md(f"name: a\ndescription: d\ncontext: {ctx}"))
            assert meta is not None
            self.assertEqual(meta.context, ctx)


class ParseSkillFullTests(unittest.TestCase):
    def test_extracts_body_after_frontmatter(self) -> None:
        body = "# Heading\n\nSkill body text."
        meta = parse_skill_full(_skill_md("name: a\ndescription: d", body))
        assert meta is not None
        self.assertEqual(meta.instructions, body.strip())

    def test_legacy_alias_matches_full_parser(self) -> None:
        content = _skill_md("name: a\ndescription: d", "## body")
        self.assertEqual(
            parse_skill_md(content).instructions,  # type: ignore[union-attr]
            parse_skill_full(content).instructions,  # type: ignore[union-attr]
        )

    def test_allowed_tools_underscore_alias_is_accepted(self) -> None:
        meta = parse_skill_full(_skill_md("name: a\ndescription: d\nallowed_tools:\n  - read_file\n  - grep"))
        assert meta is not None
        self.assertEqual(meta.allowed_tools, ["read_file", "grep"])


class LoadSkillBodyTests(unittest.TestCase):
    def test_returns_body_for_valid_skill_file(self) -> None:
        with TemporaryDirectory() as tmp:
            p = Path(tmp) / "SKILL.md"
            p.write_text(
                _skill_md("name: a\ndescription: d", "body line 1\nbody line 2"),
                encoding="utf-8",
            )
            self.assertEqual(load_skill_body(p), "body line 1\nbody line 2")

    def test_returns_empty_for_missing_file(self) -> None:
        with TemporaryDirectory() as tmp:
            self.assertEqual(load_skill_body(Path(tmp) / "missing.md"), "")


class DiscoverSkillsTests(unittest.TestCase):
    def _write(self, root: Path, rel: str, name: str, body: str = "") -> None:
        p = root / rel
        p.mkdir(parents=True, exist_ok=True)
        (p / "SKILL.md").write_text(
            _skill_md(f"name: {name}\ndescription: d for {name}", body),
            encoding="utf-8",
        )

    def test_user_skill_shadows_builtin_with_same_name(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            self._write(base, "user/echo", "echo", body="USER")
            self._write(base, "builtin/echo", "echo", body="BUILTIN")

            skills = discover_skills(str(base))
            names = [s.name for s in skills]
            self.assertEqual(names.count("echo"), 1)
            (echo,) = [s for s in skills if s.name == "echo"]
            # User-installed skill wins → not flagged as builtin.
            self.assertFalse(echo.is_builtin)
            self.assertEqual(echo.instructions, "USER")

    def test_user_copy_cannot_shadow_app_shipped_builtin(self) -> None:
        # 回归：skills/user/ 下过期的 plugin-creator 副本曾遮蔽随应用发布的
        # 内置版本，导致 Agent 依据旧指令绕过 Host plugin_pack 手工伪造签名。
        # 内置 skill 名是保留名，本地同名副本必须被忽略。
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            self._write(base, "user/plugin-creator", "plugin-creator", body="STALE USER COPY")
            self._write(base, "builtin/plugin-creator", "plugin-creator", body="STALE SEED COPY")

            (creator,) = [s for s in discover_skills(str(base)) if s.name == "plugin-creator"]
            self.assertTrue(creator.is_builtin)
            self.assertNotIn("STALE", creator.instructions)
            self.assertIn("StablEdge 插件创建器", creator.instructions)

    def test_disjoint_user_and_builtin_skills_both_returned(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            self._write(base, "user/alpha", "alpha")
            self._write(base, "builtin/beta", "beta")
            names = sorted(s.name for s in discover_skills(str(base)))
            # alpha and beta are both present plus any embedded builtins.
            self.assertIn("alpha", names)
            self.assertIn("beta", names)

    def test_metadata_only_mode_skips_body_parsing(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            self._write(base, "user/alpha", "alpha", body="ALPHA BODY")

            skills = discover_skills(str(base), metadata_only=True)
            (alpha,) = [s for s in skills if s.name == "alpha"]
            self.assertEqual(alpha.instructions, "")

    def test_invalid_skill_is_skipped_silently(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            valid = base / "user" / "ok"
            valid.mkdir(parents=True)
            (valid / "SKILL.md").write_text(_skill_md("name: ok\ndescription: d"), encoding="utf-8")
            broken = base / "user" / "broken"
            broken.mkdir(parents=True)
            (broken / "SKILL.md").write_text(
                # Missing frontmatter → parse_skill_full returns None.
                "no frontmatter at all",
                encoding="utf-8",
            )

            names = [s.name for s in discover_skills(str(base))]
            self.assertIn("ok", names)
            self.assertNotIn("broken", names)

    def test_empty_skills_dir_returns_only_embedded_builtins(self) -> None:
        # Pointing at a directory with no skills folder should still be safe;
        # discovery will fall through to the embedded builtin dir, never raise.
        skills = discover_skills(str(Path("__nonexistent_p10_test__")))
        self.assertIsInstance(skills, list)
        plugin_creator = next(skill for skill in skills if skill.name == "plugin-creator")
        self.assertTrue(plugin_creator.is_builtin)
        self.assertIn("StablEdge 插件创建器", plugin_creator.instructions)
        self.assertTrue(plugin_creator.dir_hash)
        learning_review = next(skill for skill in skills if skill.name == "project-learning-review")
        self.assertTrue(learning_review.is_builtin)
        self.assertEqual(learning_review.context, "fork")
        self.assertEqual(learning_review.allowed_tools, ["memory"])
        self.assertIsNotNone(learning_review.progressive)
        self.assertEqual(
            learning_review.progressive.always,
            ["safety-boundary", "evidence-contract", "review-flow"],
        )


class ComputeDirHashTests(unittest.TestCase):
    def _write_fixture(self, skill_dir: Path) -> None:
        skill_dir.mkdir(parents=True, exist_ok=True)
        (skill_dir / "SKILL.md").write_bytes(b"alpha")
        (skill_dir / "nested").mkdir(parents=True, exist_ok=True)
        (skill_dir / "nested" / "b.txt").write_bytes(b"beta")

    def test_compute_dir_hash_matches_rust(self) -> None:
        with TemporaryDirectory() as tmp:
            skill_dir = Path(tmp) / "skill"
            self._write_fixture(skill_dir)
            self.assertEqual(compute_dir_hash(skill_dir), _FIXTURE_HASH)

    def test_hash_is_path_independent(self) -> None:
        # 同一内容在不同绝对路径下算出的 hash 相同（内容驱动，非路径驱动）。
        with TemporaryDirectory() as tmp:
            a = Path(tmp) / "aaa" / "skill"
            b = Path(tmp) / "bbb" / "different-name"
            self._write_fixture(a)
            self._write_fixture(b)
            self.assertEqual(compute_dir_hash(a), compute_dir_hash(b))

    def test_missing_dir_returns_empty(self) -> None:
        with TemporaryDirectory() as tmp:
            self.assertEqual(compute_dir_hash(Path(tmp) / "nope"), "")

    def test_discovered_skill_carries_dir_hash(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            p = base / "user" / "alpha"
            p.mkdir(parents=True)
            (p / "SKILL.md").write_text(_skill_md("name: alpha\ndescription: d"), encoding="utf-8")
            (alpha,) = [s for s in discover_skills(str(base)) if s.name == "alpha"]
            self.assertTrue(alpha.dir_hash)
            self.assertEqual(alpha.dir_hash, compute_dir_hash(p))

    def test_plugin_skill_requires_enable_marker_and_is_not_auto_activated(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            plugin_id = "com.example.board"
            directory = base / "plugins" / plugin_id
            directory.mkdir(parents=True)
            (directory / "SKILL.md").write_text(
                _skill_md("name: plugin.com.example.board\ndescription: board\nallowed-tools: [plugin_workspace]"),
                encoding="utf-8",
            )
            self.assertFalse(any(skill.name.startswith("plugin.") for skill in discover_skills(str(base))))
            (base / "plugins" / f".{plugin_id}.enabled").write_text("enabled\n", encoding="utf-8")
            skill = next(skill for skill in discover_skills(str(base)) if skill.name == "plugin.com.example.board")
            self.assertEqual(skill.source, "plugin")
            self.assertEqual(skill.scope_type, "plugin")
            self.assertEqual(skill.scope_id, plugin_id)
            self.assertFalse(skill.auto_activate)


class DiagnosticsTests(unittest.TestCase):
    """改坏 frontmatter 不能让 Skill 无声消失：宿主据 diagnostics 保留 `uuid`，
    企业清单对账才不会把它当成"原件已删"而删掉全员的企业 Skill。"""

    def test_numeric_version_is_accepted_as_string(self) -> None:
        meta = parse_skill_metadata(_skill_md("name: v\ndescription: d\nversion: 2.1"))
        self.assertIsNotNone(meta)
        self.assertEqual(meta.version, "2.1")
        meta = parse_skill_metadata(_skill_md("name: v\ndescription: d\nversion: 3"))
        self.assertEqual(meta.version, "3")
        self.assertIsNone(explain_skill_md(_skill_md("name: v\ndescription: d\nversion: 2.1")))

    def test_explain_reports_each_failure_class(self) -> None:
        self.assertEqual(explain_skill_md("# no frontmatter\n")[0], SKILL_DIAG_NO_FRONTMATTER)
        self.assertEqual(
            explain_skill_md("\ufeff" + _skill_md("name: bom\ndescription: d"))[0],
            SKILL_DIAG_NO_FRONTMATTER,
        )
        code, message = explain_skill_md(_skill_md("name: tab\n\tdescription: d"))
        self.assertEqual(code, SKILL_DIAG_YAML_INVALID)
        self.assertIn("YAML", message)
        self.assertEqual(explain_skill_md(_skill_md("description: only"))[0], SKILL_DIAG_NAME_MISSING)
        self.assertEqual(
            explain_skill_md(_skill_md("name: ''\ndescription: d"))[0],
            SKILL_DIAG_METADATA_INVALID,
        )

    def test_discover_returns_diagnostics_for_broken_user_skill(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            good = base / "user" / "good"
            good.mkdir(parents=True)
            (good / "SKILL.md").write_text(_skill_md("name: good\ndescription: d"), encoding="utf-8")
            broken = base / "user" / "broken"
            broken.mkdir(parents=True)
            (broken / "SKILL.md").write_text(_skill_md("name: broken\n\tdescription: d"), encoding="utf-8")
            dup = base / "user" / "good-copy"
            dup.mkdir(parents=True)
            (dup / "SKILL.md").write_text(_skill_md("name: good\ndescription: d2"), encoding="utf-8")

            skills, diagnostics = discover_skills_with_diagnostics(str(base), metadata_only=True)
            self.assertEqual([s.name for s in skills if not s.is_builtin], ["good"])
            by_path = {Path(d.path).name: d for d in diagnostics}
            self.assertEqual(by_path["broken"].code, SKILL_DIAG_YAML_INVALID)
            self.assertEqual(by_path["good-copy"].code, SKILL_DIAG_DUPLICATE_NAME)
            self.assertEqual(str(broken), by_path["broken"].path)
            # 没有插件目录时不会凭空多出插件原因。
            self.assertNotIn(SKILL_DIAG_PLUGIN_DISABLED, {d.code for d in diagnostics})
            # `discover_skills` 的返回值不变。
            self.assertEqual(
                [s.name for s in discover_skills(str(base), metadata_only=True)],
                [s.name for s in skills],
            )


class PluginSkillDiagnosticsTests(unittest.TestCase):
    """插件停用时它带的 Skill 不能被宿主当成「未发现 / 解析失败」：要给出具名原因。"""

    PLUGIN_ID = "com.example.board"
    SKILL_NAME = "plugin.com.example.board"

    def _install(self, base: Path) -> Path:
        directory = base / "plugins" / self.PLUGIN_ID
        directory.mkdir(parents=True)
        (directory / "SKILL.md").write_text(
            _skill_md(f"name: {self.SKILL_NAME}\ndescription: board"),
            encoding="utf-8",
        )
        return directory

    def test_disabled_plugin_reports_named_reason_not_parse_failure(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            directory = self._install(base)
            skills, diagnostics = discover_skills_with_diagnostics(str(base), metadata_only=True)
            self.assertNotIn(self.SKILL_NAME, {s.name for s in skills})
            (diag,) = [d for d in diagnostics if d.path == str(directory)]
            self.assertEqual(diag.code, SKILL_DIAG_PLUGIN_DISABLED)
            self.assertIn(self.PLUGIN_ID, diag.message)

    def test_enabled_plugin_is_discovered_and_reason_disappears(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            directory = self._install(base)
            (base / "plugins" / f".{self.PLUGIN_ID}.enabled").write_text("enabled\n", encoding="utf-8")
            skills, diagnostics = discover_skills_with_diagnostics(str(base), metadata_only=True)
            self.assertIn(self.SKILL_NAME, {s.name for s in skills})
            self.assertEqual([d for d in diagnostics if d.path == str(directory)], [])

    def test_quarantine_and_empty_plugin_dirs_are_not_reported(self) -> None:
        with TemporaryDirectory() as tmp:
            base = Path(tmp)
            quarantine = base / "plugins" / f".{self.PLUGIN_ID}.uninstall"
            quarantine.mkdir(parents=True)
            (quarantine / "SKILL.md").write_text(_skill_md("name: x"), encoding="utf-8")
            (base / "plugins" / "com.example.empty").mkdir()
            _, diagnostics = discover_skills_with_diagnostics(str(base), metadata_only=True)
            self.assertEqual([d for d in diagnostics if d.code == SKILL_DIAG_PLUGIN_DISABLED], [])


if __name__ == "__main__":
    # Silence textwrap unused-import lint without keeping a top-level usage.
    _ = textwrap.dedent
    unittest.main()
