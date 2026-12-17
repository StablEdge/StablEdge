"""统一 Skill 安装的 Sidecar 契约与元数据校验服务。

Host 独占下载、解压、staging、原子发布与注册表写入。Sidecar 只读取 Host
放在已下发 ``cache_dir`` 下的候选 ``SKILL.md``，复用 loader 解析规则返回
metadata，并通过 Security Gateway 发起 typed preview / commit / rescan。
"""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, SerializerFunctionWrapHandler, model_serializer
from pydantic.alias_generators import to_camel

from app.config import config
from app.scope_guard import require_scope
from app.security_proxy import RustSecurityProxy
from app.skills.loader import parse_skill_full
from app.skills.progressive import build_progressive_document


class SkillInstallContract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LocalDirectorySource(SkillInstallContract):
    type: Literal["local_directory"]
    path: str = Field(min_length=1)


class LocalZipSource(SkillInstallContract):
    type: Literal["local_zip"]
    path: str = Field(min_length=1)


class HttpsArchiveSource(SkillInstallContract):
    type: Literal["https_archive"]
    url: str = Field(min_length=1)


class GithubRepoSource(SkillInstallContract):
    type: Literal["github_repo"]
    url: str = Field(min_length=1)
    reference: str | None = None


SkillInstallSource = Annotated[
    LocalDirectorySource | LocalZipSource | HttpsArchiveSource | GithubRepoSource,
    Field(discriminator="type"),
]
SkillSourceTrust = Literal["untrusted", "local", "third_party", "official_marketplace"]


class SkillInstallPreviewRequest(SkillInstallContract):
    source: SkillInstallSource


class SkillInstallMetadata(SkillInstallContract):
    name: str
    description: str = ""
    version: str = ""
    category: str = ""
    tags: list[str] = Field(default_factory=list)


class SkillInstallFile(SkillInstallContract):
    path: str
    size: int = Field(ge=0)
    sha256: str


class SkillInstallRisk(SkillInstallContract):
    code: str
    level: Literal["info", "warning", "high"]
    message: str


class SkillInstallCandidate(SkillInstallContract):
    candidate_id: str
    relative_path: str
    candidate_hash: str
    metadata: SkillInstallMetadata
    files: list[SkillInstallFile]
    risks: list[SkillInstallRisk]
    # 宿主预览附带：同名 Skill 已安装 / 当前所属合集（合集提交会改归入新合集）。
    already_installed: bool = False
    existing_bundle_id: str | None = None
    # Q-75：files 可能只列出前若干个，文件总数 / 总字节数以这两项为准。
    file_count: int = Field(default=0, ge=0)
    total_bytes: int = Field(default=0, ge=0)
    files_truncated: bool = False


class SkillInstallPreviewResult(SkillInstallContract):
    preview_token: str
    expires_at: int
    source_type: str
    source_hash: str
    source_trust: SkillSourceTrust
    install_root: str
    candidates: list[SkillInstallCandidate]
    risks: list[SkillInstallRisk]
    publisher: str | None = None
    signature: str | None = None


# Agent 经网关提交时带的审批身份（与 Rust `SkillInstallCommit*Request` 的可选字段一致）；
# 只用来定位宿主本轮状态与审批票据，本身不构成授权。
INSTALL_CLAIM_FIELDS = ("approval_id", "thread_id", "turn_id")


class InstallClaimFields(BaseModel):
    """审批身份字段；为空时序列化直接省略，保持不带审批的请求体与旧版一致。"""

    approval_id: str | None = None
    thread_id: str | None = None
    turn_id: str | None = None

    @model_serializer(mode="wrap")
    def _omit_empty_claim(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        for name in INSTALL_CLAIM_FIELDS:
            if getattr(self, name) is None:
                data.pop(name, None)
                data.pop(to_camel(name), None)
        return data


class SkillInstallCommitRequest(InstallClaimFields, SkillInstallContract):
    preview_token: str = Field(min_length=1)
    candidate_id: str = Field(min_length=1)
    candidate_hash: str = Field(min_length=1)


class SkillInstallCommitResult(SkillInstallContract):
    installed: bool
    name: str
    candidate_hash: str
    synced_count: int = Field(ge=0)


class SkillBatchContract(BaseModel):
    """批量提交的网关契约是 camelCase（与 Tauri DTO 同一结构体）；Python 侧字段仍用 snake_case。"""

    model_config = ConfigDict(extra="forbid", alias_generator=to_camel, populate_by_name=True)


class SkillBundleDraft(SkillBatchContract):
    name: str = Field(min_length=1)


class SkillInstallCommitManyRequest(InstallClaimFields, SkillBatchContract):
    preview_token: str = Field(min_length=1)
    candidate_ids: list[str] = Field(min_length=1)
    bundle: SkillBundleDraft | None = None


class SkillInstallBatchResult(SkillBatchContract):
    installed: list[str]
    bundle_id: str | None = None


class SkillInstallValidateRequest(SkillInstallContract):
    candidate_path: str = Field(min_length=1)


class SkillInstallValidationResult(SkillInstallContract):
    metadata: SkillInstallMetadata


class SkillInstallValidationError(ValueError):
    """Host preview 未满足 Agent Skills 解析规则。"""


def _validated_metadata(skill_md: str, candidate: Path) -> SkillInstallMetadata:
    parsed = parse_skill_full(skill_md)
    if parsed is None:
        raise SkillInstallValidationError("Candidate contains an invalid SKILL.md")
    progressive_errors = list(parsed.progressive_errors)
    if parsed.progressive is not None and not progressive_errors:
        _, document_errors = build_progressive_document(
            parsed.instructions,
            parsed.progressive,
            "",
            candidate,
        )
        progressive_errors.extend(document_errors)
    if progressive_errors:
        raise SkillInstallValidationError(
            "Candidate contains invalid Progressive metadata: " + "; ".join(progressive_errors)
        )
    raw_metadata = parsed.metadata or {}
    raw_tags = _metadata_str(raw_metadata, "tags")
    tags = [item.strip() for item in raw_tags.split(",") if item.strip()]
    return SkillInstallMetadata(
        name=parsed.name,
        description=parsed.description,
        version=parsed.version or "",
        category=_metadata_str(raw_metadata, "category"),
        tags=tags,
    )


def _metadata_str(metadata: dict[str, Any], key: str) -> str:
    """frontmatter ``metadata`` 的值可能是嵌套对象（``requires`` 等）；展示字段只认字符串，其余视为缺省。"""
    value = metadata.get(key)
    return value if isinstance(value, str) else ""


class SkillInstallService:
    def __init__(self, proxy: RustSecurityProxy):
        self._proxy = proxy

    async def preview(self, request: SkillInstallPreviewRequest) -> SkillInstallPreviewResult:
        require_scope("skills_dir")
        return await self._proxy.skill_install_preview(request)

    async def commit(self, request: SkillInstallCommitRequest) -> SkillInstallCommitResult:
        require_scope("skills_dir")
        return await self._proxy.skill_install_commit(request)

    async def commit_many(self, request: SkillInstallCommitManyRequest) -> SkillInstallBatchResult:
        require_scope("skills_dir")
        return await self._proxy.skill_install_commit_many(request)

    async def register_approval(self, payload: dict[str, Any]) -> dict[str, Any]:
        """弹确认卡前向宿主登记审批票据；宿主核对预览与候选后才接受。"""
        require_scope("skills_dir")
        return await self._proxy.skill_install_approval(payload)

    async def rescan(self) -> int:
        require_scope("skills_dir")
        return await self._proxy.skill_install_rescan()

    def validate(self, request: SkillInstallValidateRequest) -> SkillInstallValidationResult:
        require_scope("cache_dir")
        cache_root = Path(config.cache_dir).resolve()
        candidate = Path(request.candidate_path).resolve()
        if not candidate.is_relative_to(cache_root):
            raise SkillInstallValidationError("Candidate path is outside the Host staging scope")
        skill_md = candidate / "SKILL.md"
        try:
            content = skill_md.read_text(encoding="utf-8")
        except OSError as exc:
            raise SkillInstallValidationError("Candidate SKILL.md is not readable") from exc
        return SkillInstallValidationResult(metadata=_validated_metadata(content, candidate))
