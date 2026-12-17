import logging
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.api._envelope import ApiEnvelope, ApiError, ApiSuccess, err, ok
from app.api.settings_limits import ApprovalTimeoutSeconds, GeneralLimitsFields, MaxIterations, SubagentMaxConcurrency
from app.api.settings_models import (
    ModelAssignments,
    ModelConfigUpdate,
    apply_model_update,
    assignments_snapshot,
    plan_model_update,
    validate_catalog_membership,
)
from app.config import config, derive_kb_db_path
from app.llm.model_catalog import enabled_catalog, enabled_model_keys

logger = logging.getLogger(__name__)

router = APIRouter()


# ---------------------------------------------------------------------------
# Request / response models
# ---------------------------------------------------------------------------


class GeneralConfigUpdate(BaseModel):
    # 全部可选字段：旧前端缺字段时不触碰对应配置（落地标准 §2.4 向后兼容）。
    # 整数字段的上下限与 GET 的 `limits` 同源（`settings_limits`；迭代上限 0 = 不限）。
    max_iterations: MaxIterations | None = None
    agent_safety_confirmation_enabled: bool | None = None
    approval_timeout_seconds: ApprovalTimeoutSeconds | None = None
    # 不限时的卡片类别（整表替换）；未认识的类别会被丢弃。
    untimed_card_categories: list[str] | None = None
    # Harness（Agent Complex 档）进程级保底开关；False 强制全部回落 Lite。
    harness_enabled: bool | None = None
    # Agent Lite 的细粒度 Todo 指南；关闭时仍保留稳定的基础提示。
    lite_granular_todos_enabled: bool | None = None
    prompt_cache_ttl: Literal["5m", "1h"] | None = None
    # 单个对话的子代理并发上限（每轮派发与后台同时在跑），1 到 SUBAGENT_MAX_PARALLEL_CALLS。
    subagent_max_concurrency: SubagentMaxConcurrency | None = None
    # 非 git 项目影子仓库的补充排除规则（整表替换）；空行、超长、重复的会被丢弃。
    subagent_shadow_excludes: list[str] | None = None


class IdentitySettings(BaseModel):
    """Identity 形状（P4-1 引入，P11 前置）。

    所有字段都是**形状预留**：sidecar 当前接收并写入全局 config，但**不**
    用它们做权限决策。P11 启动后由 Host 用 JWT claim 真值填充，sidecar
    才进入 ABAC / tenant scoping。

    `tenant_id` / `user_id` 缺省为空字符串而**非** None：与全局 `config`
    的字段类型对齐，业务侧只需 `if not config.tenant_id` 即可识别"未收
    scope"。`department_id` 与之相同。
    """

    tenant_id: str = ""
    user_id: str = ""
    department_id: str | None = None


class PromptOverrideSettings(BaseModel):
    schema_version: Literal[1]
    pipeline: str
    slot: str
    content: str
    enabled: bool
    updated_at: int


class ScopeUpdate(BaseModel):
    """`POST /api/v1/settings/scope` 请求体。

    **P4-1 契约**：路径与 identity 全部由 Host 下发，sidecar 不保留默认
    兜底（`config.knowledge_base_path` 等已默认空串）。任何字段为 None
    都不写——便于 Host 后续做"局部更新"；但首次推送 Host 必定全量发出。
    """

    user_root: str | None = None
    conversations_dir: str | None = None
    knowledge_base_path: str | None = None
    skills_dir: str | None = None
    cache_dir: str | None = None
    workspace_root: str | None = None
    prompt_overrides: list[PromptOverrideSettings] | None = None
    identity: IdentitySettings | None = None


class AvailableModels(BaseModel):
    """当前账号可用的 model_key 清单。

    字段不叫 `model_keys`：`model_` 是 Pydantic 的保护前缀，会告警。
    """

    keys: list[str]
    #: DAB 目录原始项（原样透传，终端版 `models.list` 据此给完整目录）；拿不到时为空。
    models: list[dict[str, Any]] = Field(default_factory=list)


class GeneralSnapshot(GeneralLimitsFields):
    max_iterations: int
    agent_safety_confirmation_enabled: bool
    approval_timeout_seconds: int
    untimed_card_categories: list[str]
    harness_enabled: bool
    lite_granular_todos_enabled: bool
    prompt_cache_ttl: Literal["5m", "1h"]
    subagent_max_concurrency: int
    subagent_shadow_excludes: list[str]


class PromptSlotBaseline(BaseModel):
    """一个可编辑 slot 的**基底**正文，用户追加内容会附在它之后。"""

    pipeline: str
    slot: str
    #: `enterprise` | `builtin`——设置页据此说明"你的补充会附加在哪一层之后"。
    source: str
    revision: str
    content: str


class PromptPipelinePreview(BaseModel):
    """一条管线**当前生效**的完整 system prompt（只读预览，含用户追加）。"""

    pipeline: str
    chars: int
    content: str


class PromptSlotBaselines(BaseModel):
    slots: list[PromptSlotBaseline]
    previews: list[PromptPipelinePreview]


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.post("/scope", response_model=ApiEnvelope(type(None)))
async def push_scope(req: ScopeUpdate) -> ApiSuccess[None]:
    """Called by Rust after sidecar starts (and on config change) to push
    directory paths and identity (P4-1).

    **形状契约**：
    - 所有路径字段（`user_root` / `conversations_dir` / `skills_dir` /
      `cache_dir` / `knowledge_base_path`）非 None 时直接写入；为空串
      则视为"未配置"。
    - 顶层 `identity` 形状预留——`tenant_id` / `user_id` / `department_id`
      写入 `config`，但 sidecar 当前**不**用其做任何权限决策（避免误进
      P11）。
    - 业务消费点必须经 `app.scope_guard.require_scope(...)` 防御未推送
      窗口；本路由本身只负责"接收 + 写 config"。

    **`kb_db_path` 由 `knowledge_base_path` 推导**：按 `architecture.md` 约定
    `{knowledge_base_path}/.lancedb` 就地推导，它是 `knowledge_base_path` 的
    纯函数，没有独立入口；Host 只推 `knowledge_base_path`。
    """
    if req.user_root is not None:
        config.user_root = req.user_root
    if req.conversations_dir is not None:
        config.conversations_dir = req.conversations_dir
    if req.skills_dir is not None:
        config.skills_dir = req.skills_dir
    if req.knowledge_base_path is not None:
        config.knowledge_base_path = req.knowledge_base_path
        config.kb_db_path = derive_kb_db_path(req.knowledge_base_path)
    if req.cache_dir is not None:
        config.cache_dir = req.cache_dir
    if req.workspace_root is not None:
        config.workspace_root = req.workspace_root
    if req.prompt_overrides is not None:
        config.prompt_overrides = [item.model_dump(mode="python") for item in req.prompt_overrides]

    if req.identity is not None:
        config.tenant_id = req.identity.tenant_id
        config.user_id = req.identity.user_id
        config.department_id = req.identity.department_id or ""

    # user_root 就绪后恢复跨进程 general 设置（安全确认开关等）。
    if req.user_root is not None and config.user_root:
        from app.general_settings_store import load_general_settings

        load_general_settings(config.user_root)

    if config.skills_dir:
        from app.skills.watcher import start_watcher

        start_watcher(config.skills_dir)

    return ok(None)


@router.get("/models", response_model=ApiEnvelope(ModelAssignments))
async def get_models() -> ApiSuccess[ModelAssignments]:
    return ok(assignments_snapshot())


async def _fetch_valid_model_keys() -> set[str]:
    """Fetch enabled model keys from desktopAgentBackend, returns empty set on failure.

    实现搬到 `app.llm.model_catalog`：下面的 `/model-keys` 也要同一份清单，
    两处各写一份 HTTP 调用迟早分叉。
    """
    return await enabled_model_keys()


@router.get("/model-keys", response_model=ApiEnvelope(AvailableModels))
async def get_model_keys() -> ApiSuccess[AvailableModels]:
    """可用 model_key 清单（另带 DAB 原始目录项 `models`），给宿主的渠道 `!model` 与终端版 `models.list` 用。

    真源在 DAB，而"该请哪个地址"的推导（端口替换、公网走 nginx 前缀）只有
    `app.config` 知道。宿主重写一份必然与这边漂移，所以由 sidecar 转一手。

    拿不到清单时回空列表：调用方须把它当"无法校验"而不是"没有可用模型"
    （见 `app.llm.model_catalog`）。
    """
    keys, models = await enabled_catalog()
    return ok(AvailableModels(keys=sorted(keys), models=models))


@router.put("/models", response_model=ApiEnvelope(ModelAssignments))
async def update_models(
    req: ModelConfigUpdate,
) -> ApiSuccess[ModelAssignments] | ApiError:
    """Update model assignments. Persisted in memory for the current session.

    槽位语义与各自的回落目标见 `app.agent.model_slots`。sidecar 只记内存，真源在宿主：
    宿主把每次写入的回写落到用户库，sidecar 就绪前再推回来
    （`commands::agent::model_assignments_store`），sidecar 不自己落盘。各槽的思考强度随 `efforts` 一起走。
    """
    try:
        plan = plan_model_update(req)
    except ValueError as exc:
        return err(str(exc))
    if plan.updates:
        rejection = validate_catalog_membership(plan.updates, await _fetch_valid_model_keys())
        if rejection is not None:
            return rejection

    # Validate the complete patch before mutating the shared snapshot.
    apply_model_update(plan)
    return ok(assignments_snapshot())


def _general_snapshot() -> GeneralSnapshot:
    return GeneralSnapshot(
        max_iterations=config.max_iterations,
        agent_safety_confirmation_enabled=config.agent_safety_confirmation_enabled,
        approval_timeout_seconds=config.approval_timeout_seconds,
        untimed_card_categories=list(config.untimed_card_categories or []),
        harness_enabled=config.harness_enabled,
        lite_granular_todos_enabled=config.lite_granular_todos_enabled,
        prompt_cache_ttl=config.prompt_cache_ttl,
        subagent_max_concurrency=config.subagent_max_concurrency,
        subagent_shadow_excludes=list(config.subagent_shadow_excludes or []),
    )


@router.get("/general", response_model=ApiEnvelope(GeneralSnapshot))
async def get_general() -> ApiSuccess[GeneralSnapshot]:
    return ok(_general_snapshot())


@router.put("/general", response_model=ApiEnvelope(GeneralSnapshot))
async def update_general(
    req: GeneralConfigUpdate,
) -> ApiSuccess[GeneralSnapshot] | ApiError:
    from app.agent.services.card_timeouts import normalize_untimed_categories, release_untimed
    from app.general_settings_store import (
        apply_snapshot,
        save_general_settings,
        snapshot_from_config,
    )

    # 落盘失败必须整笔回滚：这里改的是运行期门禁（安全确认是安全控制项），
    # 半生效会让进程行为与 UI 显示背离——用户看到"确认已开启"，实际已被关掉。
    previous = snapshot_from_config()

    if req.max_iterations is not None:
        config.max_iterations = req.max_iterations
    if req.agent_safety_confirmation_enabled is not None:
        config.agent_safety_confirmation_enabled = req.agent_safety_confirmation_enabled
    if req.approval_timeout_seconds is not None:
        config.approval_timeout_seconds = req.approval_timeout_seconds
    if req.untimed_card_categories is not None:
        config.untimed_card_categories = normalize_untimed_categories(req.untimed_card_categories)
    if req.harness_enabled is not None:
        config.harness_enabled = req.harness_enabled
    if req.lite_granular_todos_enabled is not None:
        config.lite_granular_todos_enabled = req.lite_granular_todos_enabled
    if req.prompt_cache_ttl is not None:
        config.prompt_cache_ttl = req.prompt_cache_ttl
    if req.subagent_max_concurrency is not None:
        config.subagent_max_concurrency = req.subagent_max_concurrency
    if req.subagent_shadow_excludes is not None:
        from app.tools.delegate_limits import normalize_shadow_rules

        config.subagent_shadow_excludes = normalize_shadow_rules(req.subagent_shadow_excludes) or []

    if not save_general_settings():
        apply_snapshot(previous)
        if not (config.user_root or "").strip():
            return err("SCOPE_NOT_PUSHED: user_root required to persist general settings")
        return err("PERSIST_FAILED: unable to write general settings under user_root")

    # 新改成不限时的类别：正在等待的同类卡片也立刻停止倒计时。
    release_untimed(config.untimed_card_categories)
    return ok(_general_snapshot())


@router.get("/prompt-slots", response_model=ApiEnvelope(PromptSlotBaselines))
async def get_prompt_slot_baselines() -> ApiSuccess[PromptSlotBaselines]:
    """可编辑 role slot 的**基底**（企业模板 > 内置默认），不含用户追加内容。

    用户设置是追加而非替换（理由见 `PromptResolver` 模块注释），所以设置页需要知道
    "我的补充会附加在哪一层之后"——`source` 就是答案，企业模板到位后它自然从
    `builtin` 变成 `enterprise`。用户追加的原文已在 `UserConfig` 里，前端不需要
    sidecar 再回一遍。

    拉取企业模板会走 `LLMEngine` 的正常缓存与退避路径，因此设置页打开时最多触发一次
    按 pipeline 的条件请求，不会绕过 §4.3 的过期与 ETag 规则。

    `previews` 是同一批管线**当前生效**的完整 system prompt（含用户追加）。role 基底只占
    全文的一小部分（agent 约 450 / 4300 字符），只给编辑框的话用户会以为提示词被截断了；
    预览把安全内核、Shell/文件规则等不可编辑段落一并摊开。
    """
    from app.agent.prompts.modes import builtin_role_prompt
    from app.agent.prompts.resolver import EDITABLE_PIPELINES, EDITABLE_SLOTS, PromptResolver
    from app.api.agent.deps import _get_engine

    engine = _get_engine()
    resolver = PromptResolver(engine)
    slots: list[PromptSlotBaseline] = []
    for pipeline in sorted(EDITABLE_PIPELINES):
        for slot in sorted(EDITABLE_SLOTS):
            resolved = await resolver.resolve_inherited(pipeline, slot, builtin_role_prompt(pipeline))
            slots.append(
                PromptSlotBaseline(
                    pipeline=resolved.pipeline,
                    slot=resolved.slot,
                    source=resolved.source.value,
                    revision=resolved.revision,
                    content=resolved.content,
                )
            )
    previews = [await _build_prompt_preview(pipeline, engine) for pipeline in sorted(EDITABLE_PIPELINES)]
    return ok(PromptSlotBaselines(slots=slots, previews=previews))


async def _build_prompt_preview(pipeline: str, engine: object) -> PromptPipelinePreview:
    """走真实 `PromptBuilder` 组装预览，不复刻一份拼装逻辑。

    刻意传空工具列表、空对话：工具与用户措辞条件注入的段落（浏览器、子代理、Todo、
    技能正文等）本轮不进，得到的是"无条件段落"的真实下限。反过来构造能触发全部分支的
    合成输入才是危险做法——合成条件一旦跟不上新增段落，预览会静默漏内容，比没有预览
    更糟。UI 文案负责说明"实际对话还会按工具与问题追加段落"。
    """
    from app.agent.prompts import PromptBuilder

    builder = PromptBuilder(engine=engine, pipeline_override=pipeline)  # type: ignore[arg-type]
    content = await builder.build({"messages": [], "long_term_memory": ""}, [])  # type: ignore[arg-type]
    return PromptPipelinePreview(pipeline=pipeline, chars=len(content), content=content)
