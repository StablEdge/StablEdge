from __future__ import annotations

import re
from pathlib import Path, PurePosixPath
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.skills.constants import DEFAULT_SKILL_SEARCH_TOP_K
from app.skills.frontmatter import coerce_version_scalar

SkillResourceRole = Literal["reference", "executable", "template", "asset"]

#: sealed 企业 Skill 的正文/文件不在本机：`load/read_section/list_files/read_file` 出 marker 由
#: DAB 替换（api/03）；本地读正文的路径（`copy_file`、HTTP 详情、registry 直读）一律用此码拒绝。
SEALED_LOCAL_BODY_FORBIDDEN = "SKILL_SEALED_LOCAL_BODY_FORBIDDEN"
#: sealed 企业 Skill 的脚本本轮不落地（api/12 回归阶段实现），`run_script` 返回此稳定错误。
SEALED_ARTIFACT_NOT_AVAILABLE = "SKILL_ARTIFACT_NOT_AVAILABLE"


class SealedSkillLocalAccessError(RuntimeError):
    def __init__(self, skill_name: str) -> None:
        super().__init__(f"{SEALED_LOCAL_BODY_FORBIDDEN}: Skill '{skill_name}' 的正文由服务端提供，本机没有明文")


class ManagedSkillPublicMeta(BaseModel):
    """UB `public_meta`：sealed Skill 唯一可下发到本机的元数据（api/11）。"""

    model_config = {"extra": "allow"}

    name: str | None = None
    description: str | None = None
    allowed_tools: list[str] | None = None
    paths: list[str] | None = None
    local_tools: list[dict[str, Any]] | None = None


class ManagedSkillEntry(BaseModel):
    """Host `PUT /api/v1/skills/managed` 推来的 metadata-only 条目（`enterprise_skills::sidecar_push`）。"""

    skill_uuid: str
    version_uuid: str
    installation_uuid: str
    name: str
    description: str = ""
    body_access: str = "sealed"
    content_delivery: Literal["desktop", "dab_protected"] = "dab_protected"
    public_meta: ManagedSkillPublicMeta = Field(default_factory=ManagedSkillPublicMeta)


class SkillResource(BaseModel):
    path: str
    role: SkillResourceRole


class ProgressiveSpec(BaseModel):
    always: list[str] = Field(default_factory=list)
    resources: list[SkillResource] = Field(default_factory=list)


class SkillSection(BaseModel):
    section_id: str
    heading: str
    level: int
    content: str
    start_line: int


class ProgressiveDocument(BaseModel):
    fingerprint: str
    always_content: str
    index_content: str
    sections: list[SkillSection]
    resources: list[SkillResource]

    def section_by_id(self, section_id: str) -> SkillSection | None:
        return next((section for section in self.sections if section.section_id == section_id), None)


class SkillMetadata(BaseModel):
    """Agent Skills compatible metadata plus StablEdge runtime fields."""

    name: str
    description: str
    version: str | None = None
    license: str | None = None
    allowed_tools: list[str] | None = None
    paths: list[str] | None = None
    compatibility: str | None = None
    metadata: dict[str, Any] | None = None  # 值可嵌套（如 requires）；取字符串经 install_service._metadata_str
    raw_frontmatter: dict[str, Any] = Field(default_factory=dict, exclude=True)
    context: str = "inline"
    instructions: str = ""
    source_path: str = ""
    source: str = "agent"
    scope_type: str = "official"
    scope_id: str = "0"
    auto_activate: bool = True
    enabled: bool = True
    is_builtin: bool = False
    # 整个 skill 目录内容的 sha256（相对路径 + 内容），算法与宿主 Rust
    # `compute_dir_hash` 逐字节一致。宿主读不到 `source_path`（如打包后
    # embedded builtin 落在 sidecar bundle 内）时用它作 hash 回退，保证
    # 装载的 skill 在 `user.db.skill_registry` 里也有内容 hash。
    dir_hash: str = ""
    progressive: ProgressiveSpec | None = None
    progressive_errors: list[str] = Field(default_factory=list)
    content_delivery: Literal["desktop", "dab_protected"] = "desktop"
    # 企业 managed 条目（Host 推送）才有：DAB marker 需要固定版本 UUID；本地 Skill 全为空。
    skill_uuid: str = ""
    version_uuid: str = ""
    installation_uuid: str = ""
    body_access: str = ""
    public_meta: dict[str, Any] = Field(default_factory=dict, exclude=True)

    @field_validator("version", mode="before")
    @classmethod
    def coerce_version(cls, value: Any) -> Any:
        return coerce_version_scalar(value)

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        """Mirror Host `safe_skill_name` acceptance while preserving display name."""
        trimmed = value.strip()
        normalized: list[str] = []
        last_dash = False
        for character in trimmed:
            if character.isalnum() or character in "-_.":
                normalized.append(character)
                last_dash = False
            elif character.isspace() and not last_dash:
                normalized.append("-")
                last_dash = True
            else:
                raise ValueError("invalid skill name")
            if len(normalized) > 80:
                raise ValueError("invalid skill name")
        slug = "".join(normalized)
        if not slug or slug in {".", ".."}:
            raise ValueError("invalid skill name")
        return trimmed

    @model_validator(mode="after")
    def reject_sealed_local_content(self) -> SkillMetadata:
        if self.content_delivery == "dab_protected" and (self.instructions or self.source_path or self.dir_hash):
            raise ValueError("sealed Skill metadata cannot contain local content or a source path")
        return self

    @property
    def is_sealed(self) -> bool:
        return self.content_delivery == "dab_protected"

    @classmethod
    def from_managed(cls, entry: ManagedSkillEntry) -> SkillMetadata:
        meta = entry.public_meta
        return cls(
            name=(meta.name or entry.name).strip() or entry.name,
            description=meta.description or entry.description,
            allowed_tools=list(meta.allowed_tools) if meta.allowed_tools else None,
            paths=list(meta.paths) if meta.paths else None,
            source="enterprise_managed",
            scope_type="company",
            content_delivery=entry.content_delivery,
            skill_uuid=entry.skill_uuid.lower(),
            version_uuid=entry.version_uuid.lower(),
            installation_uuid=entry.installation_uuid,
            body_access=entry.body_access,
            public_meta=meta.model_dump(exclude_none=True),
        )


class SkillRegistry:
    """Registry for managing installed agent skills."""

    def __init__(self) -> None:
        self._skills: dict[str, SkillMetadata] = {}
        self._conditional: dict[str, SkillMetadata] = {}
        self._body_cache: dict[str, str] = {}
        self._progressive_cache: dict[tuple[str, str], ProgressiveDocument] = {}
        # 企业 managed（metadata-only）条目按 skill_uuid 保存；`reload` 只重扫磁盘，不清这里。
        self._managed: dict[str, SkillMetadata] = {}
        # 上一轮扫描里 user/ 目录下没被加载的 Skill（`SkillDiagnostic`），宿主拉取后
        # 写进 `skill_registry.sync_error`，保证改坏 frontmatter 不会让 Skill 无声消失。
        self._diagnostics: list[Any] = []
        # 宿主推来的本地 Skill 停用名单（真相源是 user.db `skill_registry.enabled`）。register 时
        # 同步套用，所以 reload 重扫磁盘也不会把停用的 Skill 短暂放回目录。
        self._host_disabled: set[str] = set()

    def register(self, skill: SkillMetadata) -> None:
        if skill.name in self._host_disabled:
            skill.enabled = False
        self._body_cache.pop(skill.name, None)
        for key in [key for key in self._progressive_cache if key[0] == skill.name]:
            self._progressive_cache.pop(key, None)
        if skill.paths:
            self._conditional[skill.name] = skill
        else:
            self._skills[skill.name] = skill

    def unregister(self, name: str) -> None:
        self._skills.pop(name, None)
        self._conditional.pop(name, None)
        self._body_cache.pop(name, None)
        for key in [key for key in self._progressive_cache if key[0] == name]:
            self._progressive_cache.pop(key, None)

    def get(self, name: str) -> SkillMetadata | None:
        """按名字取条目：本地优先；名字撞车的 managed 条目只能用 `get_by_uuid`。"""
        local = self._skills.get(name) or self._conditional.get(name)
        if local is not None:
            return local
        return next((skill for skill in self._managed.values() if skill.name == name), None)

    def get_by_uuid(self, skill_uuid: str | None) -> SkillMetadata | None:
        if not skill_uuid:
            return None
        return self._managed.get(skill_uuid.strip().lower())

    def resolve(self, skill_name: str | None, skill_uuid: str | None = None) -> SkillMetadata | None:
        """`skill` 工具入口：给了 `skill_uuid` 以它为准（可绕开名字冲突），否则按名字。"""
        by_uuid = self.get_by_uuid(skill_uuid)
        if by_uuid is not None:
            return by_uuid
        return self.get(skill_name) if skill_name else None

    # ------------------------------------------------------------------
    # Enterprise managed (metadata-only) entries pushed by the Host
    # ------------------------------------------------------------------

    def set_managed(self, entries: list[ManagedSkillEntry]) -> int:
        """整集替换 managed 条目；返回挂载数量。名字与本地冲突的条目保留，但只能经 skill_uuid 访问。"""
        managed: dict[str, SkillMetadata] = {}
        for entry in entries:
            skill = SkillMetadata.from_managed(entry)
            managed[skill.skill_uuid] = skill
        self._managed = managed
        return len(managed)

    def list_managed(self) -> list[SkillMetadata]:
        return list(self._managed.values())

    def list_all(self) -> list[SkillMetadata]:
        return list(self._skills.values()) + list(self._conditional.values()) + list(self._managed.values())

    def list_enabled(self) -> list[SkillMetadata]:
        """All enabled skills — unconditional + conditional (regardless of activation state).

        Conditional skills must appear in the catalog so the model can
        discover and invoke them via the ``skill`` tool even before a
        file-path trigger fires.  ``paths`` controls *automatic* activation,
        not *visibility*.
        """
        result = [s for s in self._skills.values() if s.enabled and s.auto_activate]
        for skill in self._conditional.values():
            if skill.enabled and skill.auto_activate:
                result.append(skill)
        for skill in self._managed.values():
            if skill.enabled:
                result.append(skill)
        return result

    def host_disabled_names(self) -> set[str]:
        return set(self._host_disabled)

    def set_host_disabled(self, names: set[str]) -> None:
        """整集替换宿主停用名单并立即套用到本地条目（见 `app.skills.enabled_state`）。"""
        self._host_disabled = set(names)
        for skill in [*self._skills.values(), *self._conditional.values()]:
            skill.enabled = skill.name not in self._host_disabled

    def toggle(self, name: str, enabled: bool) -> None:
        # 单条切换同步进停用名单，后续 reload 才不会把它恢复成启用。
        (self._host_disabled.discard if enabled else self._host_disabled.add)(name)
        if name in self._skills:
            self._skills[name].enabled = enabled
        if name in self._conditional:
            self._conditional[name].enabled = enabled

    # ------------------------------------------------------------------
    # Conditional activation — skills with `paths` frontmatter
    # ------------------------------------------------------------------

    def check_conditional_paths(self, file_paths: list[str], cwd: str = "") -> list[str]:
        """Return names of conditional skills matching *file_paths*.

        Does **not** mutate ``_skills`` or ``_conditional``.  The caller
        should merge returned names into the session's ``active_skills``
        (which uses set union, so repeated matches are harmless).
        """
        if not self._conditional or not file_paths:
            return []

        rel_paths: list[str] = []
        for fp in file_paths:
            p = PurePosixPath(fp.replace("\\", "/"))
            if cwd:
                cwd_p = PurePosixPath(cwd.replace("\\", "/"))
                try:
                    p = p.relative_to(cwd_p)
                except ValueError:
                    pass
            rel_paths.append(str(p))

        activated: list[str] = []
        for name, skill in self._conditional.items():
            if not skill.enabled or not skill.auto_activate or not skill.paths:
                continue
            if self._match_paths(skill.paths, rel_paths):
                activated.append(name)

        return activated

    @staticmethod
    def _match_paths(patterns: list[str], rel_paths: list[str]) -> bool:
        # 只用 gitignore 语义：以前缺 pathspec 时静默退到 fnmatch，`**/*.docx` 匹配不到根目录文件，
        # 打包运行时恰好没有 pathspec，路径技能的行为因此随环境而变。
        import pathspec

        spec = pathspec.GitIgnoreSpec.from_lines(patterns)
        return any(spec.match_file(rp) for rp in rel_paths)

    # ------------------------------------------------------------------
    # Matching — used by Router to decide which skills to activate
    # ------------------------------------------------------------------

    _SPLIT_RE = re.compile(r"[\s,;.!?，。；！？、]+")

    def search_skills(self, query: str, top_k: int = DEFAULT_SKILL_SEARCH_TOP_K) -> list[SkillMetadata]:
        """Return Top-K enabled skills matching *query* using metadata only."""
        from app.skills.search import search_skill_metadata

        return search_skill_metadata(self.list_enabled(), query, self._SPLIT_RE, top_k)

    def has_search_tokens(self, query: str) -> bool:
        """Whether *query* yields at least one usable search token.

        Wildcard-ish input（`*` / 标点 / 过短 token）分词后为空，关键词
        打分制对它必然返回空集；调用方（skill 工具）据此把这类查询降级
        为"浏览全量目录"而不是回一句误导性的 "No matching skills found"。
        """
        from app.skills.search import query_tokens

        return bool(query_tokens(query, self._SPLIT_RE))

    def match_by_message(self, user_message: str) -> list[SkillMetadata]:
        """Return enabled skills whose description keywords appear in *user_message*.

        Matching is case-insensitive.  A skill matches when **any** token
        (length >= 2) from its description is found in the message.  This is
        intentionally lightweight — no embeddings, no LLM call.
        """
        if not user_message:
            return []
        msg_lower = user_message.lower()
        matched: list[SkillMetadata] = []
        for skill in self.list_enabled():
            tokens = self._SPLIT_RE.split(skill.description.lower())
            for tok in tokens:
                if len(tok) >= 2 and tok in msg_lower:
                    matched.append(skill)
                    break
        return matched

    # ------------------------------------------------------------------
    # Level-2 loading — lazy body retrieval
    # ------------------------------------------------------------------

    def load_instructions(self, skill_name: str) -> str:
        """Return and cache the full legacy/raw SKILL.md body."""
        if skill_name in self._body_cache:
            return self._body_cache[skill_name]

        skill = self.get(skill_name)
        if skill is None:
            return ""
        if skill.is_sealed:
            raise SealedSkillLocalAccessError(skill_name)

        if skill.instructions:
            self._body_cache[skill_name] = skill.instructions
            return skill.instructions

        skill_md = Path(skill.source_path) / "SKILL.md"
        if not skill_md.exists():
            return ""

        from app.skills.loader import load_skill_body

        body = load_skill_body(skill_md)
        self._body_cache[skill_name] = body
        return body

    def is_loaded(self, skill_name: str) -> bool:
        """Return whether Level-2 instructions were loaded in this process."""
        return skill_name in self._body_cache

    def load_progressive_document(self, skill_name: str) -> ProgressiveDocument | None:
        """Return a validated Progressive document cached by directory fingerprint."""
        skill = self.get(skill_name)
        if skill is not None and skill.is_sealed:
            raise SealedSkillLocalAccessError(skill_name)
        if skill is None or skill.progressive is None or skill.progressive_errors:
            return None
        cache_key = (skill.name, skill.dir_hash)
        if cache_key in self._progressive_cache:
            return self._progressive_cache[cache_key]

        from app.skills.progressive import build_progressive_document

        document, errors = build_progressive_document(
            self.load_instructions(skill_name),
            skill.progressive,
            skill.dir_hash,
            Path(skill.source_path) if skill.source_path else None,
        )
        if errors:
            skill.progressive_errors = errors
            return None
        if document is not None:
            self._progressive_cache[cache_key] = document
        return document

    # ------------------------------------------------------------------
    # Reload — hot-reload skills from disk
    # ------------------------------------------------------------------

    def reload(self, skills_dir: str) -> int:
        """Re-scan *skills_dir* and rebuild the registry.

        Returns the number of skills loaded.  Body cache is cleared so
        that updated SKILL.md content is picked up on next access.
        """
        from app.skills.loader import discover_skills_with_diagnostics

        return self.replace_scanned(*discover_skills_with_diagnostics(skills_dir, metadata_only=True))

    def replace_scanned(self, skills: list[SkillMetadata], diagnostics: list[Any]) -> int:
        """用一次扫描结果替换内容：只动内存，扫描可以先在线程里做完（`skills.shared_async`）。"""
        self._skills.clear()
        self._conditional.clear()
        self._body_cache.clear()
        self._progressive_cache.clear()
        for s in skills:
            self.register(s)
        self._diagnostics = list(diagnostics)
        # managed 条目不在磁盘上，reload 后原样保留（自动"重挂"），无需 Host 重推。
        return len(self._skills) + len(self._conditional)

    def list_diagnostics(self) -> list[Any]:
        """上一轮扫描中 user/ 目录下未能加载的 Skill 及原因（`loader.SkillDiagnostic`）。"""
        return list(self._diagnostics)


# ======================================================================
# Shared singleton — used by both app.api.agent and skill_routes
# ======================================================================

_shared_registry: SkillRegistry | None = None
_on_reload_callbacks: list[callable] = []


def get_shared_registry() -> SkillRegistry:
    """Return the process-wide SkillRegistry singleton, scanning on first call.

    首次扫描会读完全部 Skill 文件；在事件循环上先 ``await skills.shared_async.ensure_shared_registry()``。
    Rust pulls ``GET /api/v1/skills/`` to sync ``skill_registry`` in ``user.db``; the sidecar never writes it.
    """
    global _shared_registry
    if _shared_registry is None:
        from app.config import config

        _shared_registry = SkillRegistry()
        _shared_registry.reload(config.skills_dir)
    return _shared_registry


def on_registry_reload(callback: callable) -> None:
    """Register a callback to be invoked after ``shared_reload()``."""
    _on_reload_callbacks.append(callback)


def shared_reload() -> int:
    """Reload the shared registry from disk and fire callbacks."""
    from app.config import config

    reg = get_shared_registry()
    count = reg.reload(config.skills_dir)
    for cb in _on_reload_callbacks:
        cb()
    return count
