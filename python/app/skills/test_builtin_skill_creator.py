"""Pins the app-shipped skill-creator to the OpenAI standard package.

StablEdge 只在 SKILL.md 里加一段由起止标记包住的补丁（`agents/stabledge.yaml` 要求）；
剥掉这段后剩余内容必须仍等于上游 blob，证明上游正文没被改写。
"""

from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from app.skills.bundled import list_bundled_files, render_bundled_manifest
from app.skills.loader import discover_skills_with_diagnostics, parse_skill_full
from app.skills.presentation import build_presentation
from app.skills.presentation_constants import SKILL_CREATOR_PATCH_BEGIN, SKILL_CREATOR_PATCH_END

_ROOT = Path(__file__).parent / "builtin" / "skill-creator"
_UPSTREAM_COMMIT = "4ab6e0fd99c6667163bc34173e3ed3a3fed75ebc"
_UPSTREAM_SKILL_GIT_BLOB = "72bc0b97e7a6476254a9d5c424c9971748402ec3"
_EXPECTED_FILES = {
    "LICENSE.txt",
    "agents/openai.yaml",
    "agents/stabledge.yaml",
    "references/openai_yaml.md",
    "references/stabledge_yaml.md",
    "scripts/generate_openai_yaml.py",
    "scripts/generate_stabledge_yaml.py",
    "scripts/init_skill.py",
    "scripts/quick_validate.py",
    # 9a60d1f79 起内置技能的 Python 依赖声明（发版预装并签名，约定见 docs/builtin-skill-python-deps.md）。
    "requirements.txt",
}


def _git_blob_sha(data: bytes) -> str:
    header = f"blob {len(data)}\0".encode()
    return hashlib.sha1(header + data).hexdigest()  # noqa: S324 - Git identity


_PATCH_RE = re.compile(
    re.escape(SKILL_CREATOR_PATCH_BEGIN) + r".*?" + re.escape(SKILL_CREATOR_PATCH_END) + r"\n\n",
    re.DOTALL,
)


def _strip_stabledge_patch(raw: bytes) -> tuple[bytes, str]:
    text = raw.decode("utf-8")
    assert text.count(SKILL_CREATOR_PATCH_BEGIN) == 1
    assert text.count(SKILL_CREATOR_PATCH_END) == 1
    match = _PATCH_RE.search(text)
    assert match is not None
    return (text[: match.start()] + text[match.end() :]).encode("utf-8"), match.group(0)


def test_builtin_skill_creator_is_pinned_to_openai_standard() -> None:
    raw = (_ROOT / "SKILL.md").read_bytes()
    upstream, patch = _strip_stabledge_patch(raw)
    assert _UPSTREAM_COMMIT
    assert _git_blob_sha(upstream) == _UPSTREAM_SKILL_GIT_BLOB
    assert "agents/stabledge.yaml" in patch
    assert "references/stabledge_yaml.md" in patch
    assert "**must**" in patch

    skill = parse_skill_full(raw.decode("utf-8"))
    assert skill is not None
    assert skill.name == "skill-creator"
    assert skill.progressive is None
    assert "extends Codex's capabilities" in skill.description
    assert skill.metadata == {"short-description": "Create or update a skill"}
    assert len(skill.instructions) > 18_000


def test_builtin_skill_creator_ships_all_standard_resources() -> None:
    skill = parse_skill_full((_ROOT / "SKILL.md").read_text(encoding="utf-8"))
    assert skill is not None
    skill.source_path = str(_ROOT)

    paths = {entry.path for entry in list_bundled_files(skill)}
    assert paths == _EXPECTED_FILES

    manifest = render_bundled_manifest(skill)
    assert "scripts/init_skill.py" in manifest
    assert "references/openai_yaml.md" in manifest
    assert "references/stabledge_yaml.md" in manifest
    assert "另有" not in manifest


def test_openai_initializer_and_validator_run_in_windows_utf8_mode() -> None:
    with TemporaryDirectory() as tmp:
        base = Path(tmp)
        init_result = subprocess.run(
            [
                sys.executable,
                "-X",
                "utf8",
                str(_ROOT / "scripts" / "init_skill.py"),
                "demo-skill",
                "--path",
                str(base),
                "--resources",
                "scripts,references",
                "--interface",
                "display_name=Demo Skill",
                "--interface",
                "short_description=Create and update demo skills",
                "--interface",
                "default_prompt=Create a demo skill",
            ],
            cwd=_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        assert init_result.returncode == 0, init_result.stderr

        skill_dir = base / "demo-skill"
        assert (skill_dir / "SKILL.md").is_file()
        assert (skill_dir / "agents" / "openai.yaml").is_file()
        assert (skill_dir / "scripts").is_dir()
        assert (skill_dir / "references").is_dir()

        skill_md = skill_dir / "SKILL.md"
        generated = skill_md.read_text(encoding="utf-8")
        generated = generated.replace(
            "description: [TODO: Complete and informative explanation of what the skill does and when to use it. "
            "Include WHEN to use this skill - specific scenarios, file types, or tasks that trigger it.]",
            "description: Create and validate demo skills for integration testing.",
        )
        skill_md.write_text(generated, encoding="utf-8")

        validate_result = subprocess.run(
            [
                sys.executable,
                "-X",
                "utf8",
                str(_ROOT / "scripts" / "quick_validate.py"),
                str(skill_dir),
            ],
            cwd=_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        assert validate_result.returncode == 0, validate_result.stderr
        assert "Skill is valid!" in validate_result.stdout


# ---------------------------------------------------------------- stabledge.yaml

_SCRIPTS = _ROOT / "scripts"
_TODO_DESCRIPTION = (
    "description: [TODO: Complete and informative explanation of what the skill does and when to use it. "
    "Include WHEN to use this skill - specific scenarios, file types, or tasks that trigger it.]"
)


def _run_script(script: str, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-X", "utf8", str(_SCRIPTS / script), *args],
        cwd=_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )


def _skill_meta(skill_dir: Path):
    skills, _ = discover_skills_with_diagnostics(str(skill_dir.parent.parent))
    (skill,) = [s for s in skills if s.name == skill_dir.name]
    return skill


def _init_demo(base: Path, *extra: str) -> Path:
    result = _run_script(
        "init_skill.py",
        "demo-skill",
        "--path",
        str(base / "user"),
        "--interface",
        "display_name=Demo Skill",
        "--interface",
        "short_description=Create and update demo skills",
        "--interface",
        "default_prompt=Use $demo-skill to create a demo",
        *extra,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    skill_dir = base / "user" / "demo-skill"
    skill_md = skill_dir / "SKILL.md"
    skill_md.write_text(
        skill_md.read_text(encoding="utf-8").replace(_TODO_DESCRIPTION, "description: Demo skill."),
        encoding="utf-8",
    )
    return skill_dir


def test_builtin_skill_creator_ships_localized_presentation() -> None:
    skill = parse_skill_full((_ROOT / "SKILL.md").read_text(encoding="utf-8"))
    assert skill is not None
    skill.source_path = str(_ROOT)
    assert build_presentation(skill, "zh-cn").display_name == "技能创作"
    assert build_presentation(skill, "zh-tw").display_name == "技能創作"
    assert build_presentation(skill, "en-us").display_name == "Skill Creator"


def test_init_skill_generates_stabledge_yaml_in_requested_language(tmp_path) -> None:
    skill_dir = _init_demo(
        tmp_path,
        "--locale",
        "zh_CN",
        "--localized",
        "display_name=演示技能",
        "--localized",
        "short_description=创建和更新演示技能",
    )
    assert (skill_dir / "agents" / "stabledge.yaml").is_file()
    skill = _skill_meta(skill_dir)
    zh = build_presentation(skill, "zh-cn")
    en = build_presentation(skill, "en")
    assert (zh.display_name, zh.short_description) == ("演示技能", "创建和更新演示技能")
    assert (en.display_name, en.short_description) == ("Demo Skill", "Create and update demo skills")
    assert zh.default_prompt == "Use $demo-skill to create a demo"

    validate = _run_script("quick_validate.py", str(skill_dir))
    assert validate.returncode == 0, validate.stdout


def test_init_skill_english_locale_writes_only_en_entry(tmp_path) -> None:
    skill_dir = _init_demo(tmp_path, "--locale", "en-US")
    text = (skill_dir / "agents" / "stabledge.yaml").read_text(encoding="utf-8")
    assert "  en:\n" in text and "zh" not in text
    assert build_presentation(_skill_meta(skill_dir), "fr").display_name == "Demo Skill"


def test_init_skill_defaults_to_system_language(tmp_path) -> None:
    skill_dir = _init_demo(tmp_path)
    assert (skill_dir / "agents" / "stabledge.yaml").is_file()
    assert build_presentation(_skill_meta(skill_dir), "en").display_name == "Demo Skill"


def test_generate_stabledge_yaml_rejects_bad_input(tmp_path) -> None:
    skill_dir = _init_demo(tmp_path, "--locale", "en")
    bad_locale = _run_script("generate_stabledge_yaml.py", str(skill_dir), "--locale", "../zh")
    assert bad_locale.returncode == 1 and "Invalid --locale" in bad_locale.stdout
    bad_key = _run_script("generate_stabledge_yaml.py", str(skill_dir), "--localized", "brand_color=#fff")
    assert bad_key.returncode == 1 and "Unknown --localized field" in bad_key.stdout
    too_long = _run_script(
        "generate_stabledge_yaml.py",
        str(skill_dir),
        "--locale",
        "zh-CN",
        "--localized",
        "short_description=" + "长" * 65,
    )
    assert too_long.returncode == 1


def test_broken_stabledge_yaml_never_blocks_validation_or_loading(tmp_path) -> None:
    skill_dir = _init_demo(tmp_path, "--locale", "en")
    (skill_dir / "agents" / "stabledge.yaml").write_text("interface: [broken", encoding="utf-8")
    validate = _run_script("quick_validate.py", str(skill_dir))
    assert validate.returncode == 0, validate.stdout
    skill = _skill_meta(skill_dir)
    assert build_presentation(skill, "en").display_name == "Demo Skill"  # 回退到 openai.yaml

    (skill_dir / "agents" / "stabledge.yaml").unlink()
    assert build_presentation(_skill_meta(skill_dir), "zh-cn").display_name == "Demo Skill"
