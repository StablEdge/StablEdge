from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.api._envelope import ApiEnvelope, ApiError, ApiSuccess, err, ok
from app.api.transport import require_host_internal
from app.config import config
from app.scope_guard import ScopeNotPushedError
from app.security_proxy import RustSecurityProxy
from app.skills.constants import (
    SIDECAR_SKILL_ENABLED_STATE_ROUTE,
    SIDECAR_SKILL_INSTALL_VALIDATE_ROUTE,
    SKILL_INSTALL_VALIDATION_FAILED,
)
from app.skills.enabled_state import (
    SkillEnabledStateRequest,
    SkillEnabledStateResult,
    apply_enabled_state,
)
from app.skills.install_service import (
    SkillInstallService,
    SkillInstallValidateRequest,
    SkillInstallValidationResult,
)
from app.skills.loader import SkillDiagnostic
from app.skills.presentation import SkillPresentation, presentation_for
from app.skills.registry import (
    ManagedSkillEntry,
    get_shared_registry,
)
from app.skills.shared_async import ensure_shared_registry, shared_reload_async

# 首次扫描在线程里做完再进路由，路由里同步读的 get_shared_registry() 不会卡事件循环。
router = APIRouter(dependencies=[Depends(ensure_shared_registry)])


# ---------------------------------------------------------------------------
# Request / response models
# ---------------------------------------------------------------------------


class SkillSummary(BaseModel):
    """`/api/v1/skills` 列表项。与 Tauri `skill_registry` 表 / `SkillRow` 的
    wire shape 明确是不同产物——后者含 marketplace / sync 元数据；本类型
    只反映 sidecar 侧注册表（registry）的 live 视图，不混入持久化字段。"""

    name: str
    description: str
    version: str | None = None
    enabled: bool = True
    allowed_tools: list[str] = []
    source_path: str = ""
    is_builtin: bool = False
    source: str = "agent"
    # 内容 sha256（与宿主 Rust compute_dir_hash 一致）；供宿主读不到
    # source_path 时作 dir_hash 回退，保证装载 skill 也有内容 hash。
    dir_hash: str = ""
    # 企业 managed 条目才非空：宿主 `pull_sidecar_skills_to_db` 据 `content_delivery`
    # 跳过 metadata-only 条目（它们的事实源是 `enterprise_skill_*` 表，不进 skill_registry）。
    skill_uuid: str = ""
    content_delivery: str = "desktop"


class SkillToggleResult(BaseModel):
    name: str
    enabled: bool


class SkillReloadResult(BaseModel):
    loaded: int
    # 本轮扫描里 user/ 目录下没被加载的 Skill 及原因；编辑保存后前端据此立刻提示，
    # 宿主 `pull_sidecar_skills_to_db` 也据此写 `skill_registry.sync_error`。
    diagnostics: list[SkillDiagnostic] = Field(default_factory=list)


class ManagedSkillsRequest(BaseModel):
    """`PUT /managed`：Host 整集替换企业 managed（metadata-only）条目。"""

    company_uuid: str = ""
    entries: list[ManagedSkillEntry] = Field(default_factory=list)


class ManagedSkillsResult(BaseModel):
    company_uuid: str
    mounted: int


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.get("/", response_model=ApiEnvelope(list[SkillSummary]))
async def list_skills() -> ApiSuccess[list[SkillSummary]]:
    reg = get_shared_registry()
    skills = reg.list_all()
    summaries = [
        SkillSummary(
            name=s.name,
            description=s.description,
            version=s.version,
            enabled=s.enabled,
            allowed_tools=s.allowed_tools or [],
            source_path=s.source_path,
            is_builtin=s.is_builtin,
            source=s.source,
            dir_hash=s.dir_hash,
            skill_uuid=s.skill_uuid,
            content_delivery=s.content_delivery,
        )
        for s in skills
    ]
    return ok(summaries)


@router.get("/presentation", response_model=ApiEnvelope(list[SkillPresentation]))
async def list_skill_presentations(locale: str = "") -> ApiSuccess[list[SkillPresentation]]:
    """本地技能在界面语言 ``locale`` 下的显示名 / 简介 / 图标（`agents/stabledge.yaml`）。

    只读、可选：没有展示 yaml 的技能回退到 `openai.yaml` 与 frontmatter；企业 managed
    条目没有本地目录（`source_path` 为空），只回退到 frontmatter。
    """
    return ok([presentation_for(s, locale) for s in get_shared_registry().list_all()])


@router.get("/diagnostics", response_model=ApiEnvelope(list[SkillDiagnostic]))
async def list_skill_diagnostics() -> ApiSuccess[list[SkillDiagnostic]]:
    """上一轮扫描里 user/ 目录下没被加载的 Skill（目录路径 + 错误码 + 原因）。

    宿主 `pull_sidecar_skills_to_db` 在拉完列表后读它：目录还在但不在列表里的行
    写 `sync_error` 而不是删行（删行会丢 `uuid`，企业清单会误判"原件已删"）。
    """
    return ok(get_shared_registry().list_diagnostics())


@router.put("/managed", response_model=ApiEnvelope(ManagedSkillsResult))
async def set_managed_skills(req: ManagedSkillsRequest, request: Request) -> ApiSuccess[ManagedSkillsResult]:
    """企业 managed 条目整集替换；只接受宿主自己推送。条目不落盘，reload 后自动保留。"""
    require_host_internal(request)
    mounted = get_shared_registry().set_managed(req.entries)
    return ok(ManagedSkillsResult(company_uuid=req.company_uuid, mounted=mounted))


def _install_service() -> SkillInstallService:
    return SkillInstallService(RustSecurityProxy(config.rust_security_url))


def _install_error(exc: Exception, fallback_code: str, *, retryable: bool = False) -> ApiError:
    if isinstance(exc, ScopeNotPushedError):
        return err(str(exc), code=exc.code, retryable=True)
    return err(str(exc), code=fallback_code, retryable=retryable)


@router.post(
    SIDECAR_SKILL_INSTALL_VALIDATE_ROUTE,
    response_model=ApiEnvelope(SkillInstallValidationResult),
)
async def validate_skill_install(
    req: SkillInstallValidateRequest,
    request: Request,
) -> ApiSuccess[SkillInstallValidationResult] | ApiError:
    # 只认宿主经管道自己发的请求，前端代发的不算。
    require_host_internal(request)
    try:
        return ok(_install_service().validate(req))
    except Exception as exc:
        return _install_error(exc, SKILL_INSTALL_VALIDATION_FAILED)


@router.put("/{name}/toggle", response_model=ApiEnvelope(SkillToggleResult))
async def toggle_skill(
    name: str,
    enabled: bool = True,
) -> ApiSuccess[SkillToggleResult] | ApiError:
    reg = get_shared_registry()
    skill = reg.get(name)
    if not skill:
        return err(f"Skill '{name}' not found")
    reg.toggle(name, enabled)
    return ok(SkillToggleResult(name=name, enabled=enabled))


@router.put(SIDECAR_SKILL_ENABLED_STATE_ROUTE, response_model=ApiEnvelope(SkillEnabledStateResult))
async def set_skill_enabled_state(req: SkillEnabledStateRequest) -> ApiSuccess[SkillEnabledStateResult]:
    """批量启停：宿主就绪 / reload 后推完整停用名单（replace），Skill 合集整组启停用 patch。

    未知名字不报错，写进名单并在 `unknown` 里列出；之后加载到的同名 Skill 直接是停用态。
    """
    return ok(apply_enabled_state(get_shared_registry(), req))


@router.post("/reload", response_model=ApiEnvelope(SkillReloadResult))
async def reload_skills() -> ApiSuccess[SkillReloadResult]:
    """Hot-reload all skills from disk (user/ + builtin/).

    This uses ``shared_reload_async`` (scan in a worker thread) which also invalidates
    the compiled LangGraph graph so the next agent request picks up new skills.
    """
    count = await shared_reload_async()
    return ok(SkillReloadResult(loaded=count, diagnostics=get_shared_registry().list_diagnostics()))
