"""Load and parse SKILL.md files following the Agent Skills standard (agentskills.io)."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path

import yaml
from pydantic import BaseModel

from app.plugins.availability import offered_skills

# compute_dir_hash 从这里重新导出，旧的 `from app.skills.loader import compute_dir_hash` 继续可用。
from app.skills.dir_hash import cached_dir_hash
from app.skills.dir_hash import compute_dir_hash as compute_dir_hash
from app.skills.progressive import parse_progressive_spec
from app.skills.registry import SkillMetadata

_FRONT_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?(.*)", re.DOTALL)
_PLAIN_DESCRIPTION_RE = re.compile(r"^description:[ \t]+(.+)$")
_YAML_STRUCTURED_SCALAR_PREFIXES = frozenset("'\"[{|>&*!?-:#%@`")

_LOGGER = logging.getLogger(__name__)


def _parse_cursor_compatible_frontmatter(frontmatter: str) -> dict | None:
    """Parse Cursor-compatible plain ``description`` values conservatively.

    Cursor accepts common Agent Skills whose one-line description contains an
    unquoted ``": "`` sequence. Strict YAML rejects those files. Keep strict
    YAML as the primary parser and repair only that single, top-level scalar;
    malformed mappings, collections, quoted values, and all other fields stay
    fail-closed.
    """
    lines = frontmatter.splitlines()
    matches: list[tuple[int, str]] = []
    for index, line in enumerate(lines):
        match = _PLAIN_DESCRIPTION_RE.fullmatch(line)
        if match is not None:
            matches.append((index, match.group(1)))
    if len(matches) != 1:
        return None

    index, raw_description = matches[0]
    stripped = raw_description.lstrip()
    if ": " not in raw_description or not stripped or stripped[0] in _YAML_STRUCTURED_SCALAR_PREFIXES:
        return None

    lines[index] = f"description: {json.dumps(raw_description, ensure_ascii=False)}"
    try:
        repaired = yaml.safe_load("\n".join(lines))
    except yaml.YAMLError:
        return None
    if not isinstance(repaired, dict) or "name" not in repaired:
        return None

    _LOGGER.info(
        "Accepted Cursor-compatible unquoted colon in Skill description (code=SKILL_FRONTMATTER_CURSOR_COMPAT)"
    )
    return repaired


def _parse_frontmatter(content: str) -> tuple[dict | None, str]:
    """Split SKILL.md content into (yaml_dict, body_text)."""
    m = _FRONT_RE.match(content)
    if not m:
        return None, ""
    frontmatter = m.group(1)
    try:
        meta = yaml.safe_load(frontmatter)
    except yaml.YAMLError:
        meta = _parse_cursor_compatible_frontmatter(frontmatter)
    if not isinstance(meta, dict) or "name" not in meta:
        return None, ""
    return meta, m.group(2).strip()


class SkillDiagnostic(BaseModel):
    """一条 `SKILL.md` 为什么没被加载。

    `path` 是 Skill 目录（`SKILL.md` 所在目录）的绝对路径——宿主用它匹配
    `skill_registry.source_path`；`code` 是稳定错误码，`message` 是给人看的原因。
    """

    path: str
    code: str
    message: str


SKILL_DIAG_READ_FAILED = "SKILL_MD_READ_FAILED"
SKILL_DIAG_NO_FRONTMATTER = "SKILL_MD_NO_FRONTMATTER"
SKILL_DIAG_YAML_INVALID = "SKILL_MD_YAML_INVALID"
SKILL_DIAG_NAME_MISSING = "SKILL_MD_NAME_MISSING"
SKILL_DIAG_METADATA_INVALID = "SKILL_MD_METADATA_INVALID"
SKILL_DIAG_BUILTIN_SHADOWED = "SKILL_BUILTIN_SHADOW_IGNORED"
SKILL_DIAG_DUPLICATE_NAME = "SKILL_MD_DUPLICATE_NAME"
# 插件携带的 Skill 因所属插件未启用（缺 Host 激活标记）而跳过；SKILL.md 本身没问题。
SKILL_DIAG_PLUGIN_DISABLED = "SKILL_PLUGIN_DISABLED"


def explain_skill_md(content: str) -> tuple[str, str] | None:
    """解释一份 SKILL.md 为什么解析不出来；能解析时返回 ``None``。

    与 :func:`parse_skill_metadata` 的判定一致，只是把"返回 None"的每个分支翻译成
    ``(code, message)``。宿主与前端据此告诉用户改坏了哪里，而不是让 Skill 悄悄消失。
    """
    if content.startswith("\ufeff"):
        return SKILL_DIAG_NO_FRONTMATTER, "文件以 BOM 开头，frontmatter 必须从第一个字符 `---` 开始"
    m = _FRONT_RE.match(content)
    if not m:
        return SKILL_DIAG_NO_FRONTMATTER, "缺少 `---` 包裹的 YAML frontmatter"
    frontmatter = m.group(1)
    try:
        meta = yaml.safe_load(frontmatter)
    except yaml.YAMLError as exc:
        meta = _parse_cursor_compatible_frontmatter(frontmatter)
        if meta is None:
            detail = str(getattr(exc, "problem", None) or exc).strip().splitlines()[0]
            mark = getattr(exc, "problem_mark", None)
            where = f"（第 {mark.line + 2} 行）" if mark is not None else ""
            return SKILL_DIAG_YAML_INVALID, f"frontmatter 不是合法 YAML{where}: {detail}"
    if not isinstance(meta, dict):
        return SKILL_DIAG_YAML_INVALID, "frontmatter 必须是键值映射"
    if "name" not in meta:
        return SKILL_DIAG_NAME_MISSING, "frontmatter 缺少 `name`"
    try:
        _meta_from_dict(meta)
    except ValueError as exc:
        first = str(exc).strip().splitlines()
        summary = "; ".join(line.strip() for line in first[:3] if line.strip())
        return SKILL_DIAG_METADATA_INVALID, f"frontmatter 字段不合法: {summary}"
    return None


def _meta_from_dict(meta: dict, *, instructions: str = "", source: str = "") -> SkillMetadata:
    raw_paths = meta.get("paths")
    paths: list[str] | None = None
    if isinstance(raw_paths, list):
        paths = [str(p) for p in raw_paths if p]
    elif isinstance(raw_paths, str) and raw_paths.strip():
        paths = [raw_paths.strip()]

    raw_context = meta.get("context", "inline")
    context = raw_context if raw_context in ("inline", "fork") else "inline"
    progressive, progressive_errors = parse_progressive_spec(meta)

    return SkillMetadata(
        name=meta["name"],
        description=meta.get("description", ""),
        version=meta.get("version"),
        license=meta.get("license"),
        allowed_tools=meta.get("allowed-tools") or meta.get("allowed_tools"),
        paths=paths or None,
        compatibility=meta.get("compatibility"),
        metadata=meta.get("metadata"),
        raw_frontmatter=dict(meta),
        context=context,
        instructions=instructions,
        source_path=source,
        enabled=True,
        progressive=progressive,
        progressive_errors=progressive_errors,
    )


# ------------------------------------------------------------------
# Level 1 — frontmatter only (lightweight, for registry/matching)
# ------------------------------------------------------------------


def parse_skill_metadata(content: str) -> SkillMetadata | None:
    """Parse only YAML frontmatter from SKILL.md content.

    The ``instructions`` field is left empty — use :func:`parse_skill_full`
    or :func:`load_skill_body` when the full body is needed.
    """
    meta, _ = _parse_frontmatter(content)
    if meta is None:
        return None
    try:
        return _meta_from_dict(meta)
    except ValueError:
        return None


# ------------------------------------------------------------------
# Level 2 — frontmatter + body (for injection into executor)
# ------------------------------------------------------------------


def parse_skill_full(content: str) -> SkillMetadata | None:
    """Parse YAML frontmatter **and** markdown body from SKILL.md content."""
    meta, body = _parse_frontmatter(content)
    if meta is None:
        return None
    try:
        return _meta_from_dict(meta, instructions=body)
    except ValueError:
        return None


def load_skill_body(skill_md: Path) -> str:
    """Read a SKILL.md file from disk and return only the body portion."""
    try:
        content = skill_md.read_text(encoding="utf-8")
    except OSError:
        return ""
    _, body = _parse_frontmatter(content)
    return body


# ------------------------------------------------------------------
# Backward-compat alias
# ------------------------------------------------------------------


def parse_skill_md(content: str) -> SkillMetadata | None:
    """Legacy wrapper — same as :func:`parse_skill_full`."""
    return parse_skill_full(content)


# ------------------------------------------------------------------
# Discovery
# ------------------------------------------------------------------

_EMBEDDED_BUILTIN_DIR = Path(__file__).resolve().parent / "builtin"


def _embedded_builtin_names() -> set[str]:
    """随应用打包发布的内置 skill 名集合（保留名，不可被本地副本遮蔽）。

    内置 skill 的指令必须与当前运行的 Host 能力（工具、协议、错误码）同步演进。
    若允许 ``skills/user/`` 或 seed-copy 目录中的过期副本按同名优先生效，Agent
    会拿着旧指令指挥新系统（例如绕过 ``plugin_pack`` 手工伪造签名）。
    """
    names: set[str] = set()
    if not _EMBEDDED_BUILTIN_DIR.exists():
        return names
    for skill_md in _EMBEDDED_BUILTIN_DIR.rglob("SKILL.md"):
        try:
            meta = parse_skill_metadata(skill_md.read_text(encoding="utf-8"))
        except Exception:
            continue
        if meta:
            names.add(meta.name)
    return names


def _note(
    diagnostics: list[SkillDiagnostic] | None,
    skill_dir: Path,
    code: str,
    message: str,
) -> None:
    _LOGGER.warning("Skipping skill at %s: %s (code=%s)", skill_dir, message, code)
    if diagnostics is not None:
        diagnostics.append(SkillDiagnostic(path=str(skill_dir), code=code, message=message))


def _scan_dir(
    search_root: Path,
    is_builtin: bool,
    metadata_only: bool,
    seen: set[str],
    reserved: frozenset[str] | set[str] = frozenset(),
    diagnostics: list[SkillDiagnostic] | None = None,
) -> list[SkillMetadata]:
    results: list[SkillMetadata] = []
    if not search_root.exists():
        return results
    for skill_md in sorted(search_root.rglob("SKILL.md")):
        skill_dir = skill_md.parent
        try:
            content = skill_md.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            _note(diagnostics, skill_dir, SKILL_DIAG_READ_FAILED, f"读取 SKILL.md 失败: {exc}")
            continue
        try:
            meta = parse_skill_metadata(content) if metadata_only else parse_skill_full(content)
        except Exception as exc:  # 解析器内部异常也不能让 Skill 无声消失
            _note(diagnostics, skill_dir, SKILL_DIAG_METADATA_INVALID, f"解析 SKILL.md 异常: {exc}")
            continue
        if meta is None:
            code, message = explain_skill_md(content) or (
                SKILL_DIAG_METADATA_INVALID,
                "SKILL.md 无法解析",
            )
            _note(diagnostics, skill_dir, code, message)
            continue
        if meta.name in reserved:
            _note(
                diagnostics,
                skill_dir,
                SKILL_DIAG_BUILTIN_SHADOWED,
                f"名字 {meta.name!r} 被随应用发布的内置 Skill 保留，本地副本被忽略",
            )
            continue
        if meta.name in seen:
            _note(
                diagnostics,
                skill_dir,
                SKILL_DIAG_DUPLICATE_NAME,
                f"名字 {meta.name!r} 已被另一个目录的 Skill 占用，本目录被忽略",
            )
            continue
        try:
            meta.source_path = str(skill_dir)
            meta.is_builtin = is_builtin
            meta.dir_hash = cached_dir_hash(skill_dir)
        except Exception as exc:
            _note(diagnostics, skill_dir, SKILL_DIAG_READ_FAILED, f"读取 Skill 目录失败: {exc}")
            continue
        results.append(meta)
        seen.add(meta.name)
    return results


def _scan_plugin_skills(
    plugins_root: Path,
    metadata_only: bool,
    seen: set[str],
    diagnostics: list[SkillDiagnostic] | None = None,
) -> list[SkillMetadata]:
    results: list[SkillMetadata] = []
    if not plugins_root.is_dir():
        return results
    for directory in plugins_root.iterdir():
        if not directory.is_dir():
            continue
        plugin_id = directory.name
        skill_md = directory / "SKILL.md"
        if not (plugins_root / f".{plugin_id}.enabled").is_file():
            # 宿主据此把行标成「所属插件未启用」，而不是缺省的「未发现 / 解析失败」。
            # 点开头的是安装 / 卸载过程中的隔离目录，不是插件。
            # 插件停用是正常状态，不走 `_note` 的 warning 日志。
            if diagnostics is not None and not plugin_id.startswith(".") and skill_md.is_file():
                diagnostics.append(
                    SkillDiagnostic(
                        path=str(directory),
                        code=SKILL_DIAG_PLUGIN_DISABLED,
                        message=f"所属插件 {plugin_id} 未启用，插件 Skill 随插件停用",
                    )
                )
            continue
        try:
            content = skill_md.read_text(encoding="utf-8")
            meta = parse_skill_metadata(content) if metadata_only else parse_skill_full(content)
            expected_name = f"plugin.{plugin_id}"
            if not meta or meta.name != expected_name or expected_name in seen:
                continue
            meta.source_path = str(directory)
            meta.source = "plugin"
            meta.scope_type = "plugin"
            meta.scope_id = plugin_id
            meta.auto_activate = False
            meta.is_builtin = False
            meta.dir_hash = cached_dir_hash(directory)
            results.append(meta)
            seen.add(expected_name)
        except Exception:
            continue
    return results


def discover_skills_with_diagnostics(
    skills_dir: str,
    *,
    metadata_only: bool = False,
) -> tuple[list[SkillMetadata], list[SkillDiagnostic]]:
    """同 :func:`discover_skills`，并返回**用户目录**里没被加载的 Skill 及原因。

    只对 ``user/`` 记解析类 diagnostics：那是用户会编辑、会登记到企业清单的目录；内置 /
    插件目录的问题走日志即可。例外：插件 Skill 因所属插件未启用被跳过时记
    ``SKILL_PLUGIN_DISABLED``，免得宿主把它当成 SKILL.md 解析失败。
    """
    base = Path(skills_dir).expanduser() if skills_dir else Path("__nonexistent__")
    seen: set[str] = set()
    skills: list[SkillMetadata] = []
    diagnostics: list[SkillDiagnostic] = []
    reserved = _embedded_builtin_names()

    skills.extend(_scan_dir(base / "user", False, metadata_only, seen, reserved, diagnostics))
    skills.extend(_scan_plugin_skills(base / "plugins", metadata_only, seen, diagnostics))
    skills.extend(_scan_dir(base / "builtin", True, metadata_only, seen, reserved))
    skills.extend(_scan_dir(_EMBEDDED_BUILTIN_DIR, True, metadata_only, seen))

    # 这台机器不开放插件时，离不开插件的 Skill 不进目录（开不开放由宿主告知，见 app.plugins.availability）。
    return offered_skills(skills), diagnostics


def discover_skills(
    skills_dir: str,
    *,
    metadata_only: bool = False,
) -> list[SkillMetadata]:
    """Discover all SKILL.md files.

    Scan order (first match wins by name):
    1. ``{skills_dir}/user/``   — user-installed skills
    2. ``{skills_dir}/plugins/`` — enabled Host-managed plugin skills
    3. ``{skills_dir}/builtin/`` — user-side builtins (seed-copied)
    4. Embedded package builtin dir — shipped with the Python package

    Exception: names of embedded builtin skills are **reserved**. Local copies
    in ``user/`` or seed ``builtin/`` with the same name are ignored (with a
    warning) so stale duplicates can never shadow the instructions shipped
    with the running app version.
    """
    skills, _ = discover_skills_with_diagnostics(skills_dir, metadata_only=metadata_only)
    return skills
