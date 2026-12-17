"""Sidecar agent 域的 Pydantic 请求 / 响应 DTO。

这些 DTO 是 `/api/v1/agent/*` 的 wire shape 锚点：宿主与前端通过
`docs/events.md` / `command-policy.json` 锁定字段集合，**不得**在 P7-6 拆分
中改名 / 改默认值 / 改可选性。如需扩展字段，请走独立的 wire 演进切片。
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationInfo, field_validator, model_validator

from app.agent.team.contracts import TeamTurnContext
from app.agent.team_hooks import ColleagueAgentRequest, ShareReferenceItem, TriggerRefItem
from app.llm.model_key import require_concrete_model_key

from .focus_contracts import (
    FOCUS_SYSTEM_PROMPT_MAX_CHARS,
    FOCUS_TERMINALS_MAX,
    FocusContext,
    FocusTerminal,
    focus_state,
)
from .head_contracts import (
    PATH_MAX_CHARS,
    QUESTION_ANSWERS_MAX,
    SYSTEM_ORIGIN_QUESTION_ANSWER,
    WORKSPACE_LIST_LIMITS,
    InterruptRecord,
    OpenFileItem,
    QuestionAnswerRef,
    QuestionScope,
    ThreadLinksContext,
    TodoSnapshotItem,
    question_state,  # noqa: F401 -- 与 focus_state 同为请求 → state 的转换，调用方从 contracts 取
)
from .history_contracts import HistoryItem, ImageAttachment
from .plugin_binding_contracts import PluginBinding
from .plugin_origin import PluginOriginRequestFields
from .reference_contracts import CodeReferenceItem, OfficeReferenceItem, PluginChipItem

# head 上报 DTO 已拆到 head_contracts、专注模式拆到 focus_contracts、插件绑定拆到 plugin_binding_contracts、
# 历史项与图片附件拆到 history_contracts；这里继续导出，调用方的 import 路径不变。
__all__ = [
    "HistoryItem",
    "ImageAttachment",
    "CodeReferenceItem",
    "OfficeReferenceItem",
    "PluginChipItem",
    "FOCUS_SYSTEM_PROMPT_MAX_CHARS",
    "FOCUS_TERMINALS_MAX",
    "FocusContext",
    "FocusTerminal",
    "focus_state",
    "InterruptRecord",
    "OpenFileItem",
    "PluginBinding",
    "QuestionAnswerRef",
    "QuestionScope",
    "ThreadLinksContext",
    "TodoSnapshotItem",
]


class TaskBuilderContext(BaseModel):
    """任务画布搭建 Agent 的结构化上下文。

    `node_schemas` 来自前端任务节点注册表，`graph` 是当前编辑会话快照。
    两者只供专属 prompt 与图工具使用，不进入普通会话模式。
    """

    task_id: str | None = None
    node_schemas: list[dict]
    graph: dict
    # 对话页任务档：一个会话可管理多个任务（开放 task_list / task_new / task_open）。
    multi_task: bool = False
    # 本会话已有的任务草稿摘要（task_id / name / saved）；仅 multi_task 时有值。
    drafts: list[dict] = []
    # 画布下拉框里的可选值：models / default_model_key / remote_targets / agent_tools。
    resources: dict = {}


class SkillRuntimeStateItem(BaseModel):
    """Client-carried Skill metadata; Sidecar revalidates every field."""

    model_config = ConfigDict(extra="forbid")

    skill_name: str = Field(min_length=1)
    fingerprint: str
    loaded_section_ids: list[str] = Field(default_factory=list)
    last_used_at: float = 0


class CacheAffinity(BaseModel):
    """分叉对话借用的父对话缓存身份；由 Host 按分叉来源读出，前端不可伪造。"""

    model_config = ConfigDict(extra="forbid")

    conversation_id: str = Field(min_length=1, max_length=256)
    cache_epoch: int = Field(default=1, ge=1)


class MessageRequest(PluginOriginRequestFields):
    """`POST /message` 与 `POST /stream` 共用的入参。

    `chat_mode` 默认 "agent"；"plan" 走规划生成流程；"chat" 为只读会话
    （工具白名单见 `mode_policy.CHAT_ALLOWED_TOOLS`）；未知值回落 "agent"（跨进程版本兼容）。`force_supervisor`
    在 supervisor 模式下用于强制走主代理；`mention_users` 已不再消费（见字段注释）。
    `enable_thinking` 默认 `True`——为 `True` 时若带 `reasoning_effort` 则绑定
    `thinking="enabled"` + `reasoning_effort`，否则不注入由模型默认；为 `False`
    时绑定 `thinking="disabled"` 强制关闭思考。`reasoning_effort` 为用户选定的
    思考强度档位 id（取自 public-models `thinking_efforts`），缺省时后端回落默认档。
    """

    thread_id: str
    stream_id: str | None = None
    quota_request_id: str | None = None
    assistant_turn_id: str | None = None
    content: str
    # 系统生成的轮次（后台结论唤醒 / 其他对话 Agent 来信）：content 写进 foot 的同名键、不作为 body，模型不会当成用户说的话。
    # question_answer 例外：有 body（用户的回答），问题原文随 question_answers 进 foot。plugin_resume：用户点了插件暂停卡片的「继续」，
    # 正文由宿主常量拼好，同样进 foot。scheduled_task：对话定时到点由宿主发起的轮次（`SystemOrigin::ScheduledTask`），foot 语义见 S2。
    system_origin: (
        Literal["subagent_results", "peer_message", "question_answer", "plugin_resume", "scheduled_task"] | None
    ) = None
    question_answers: list[QuestionAnswerRef] | None = None
    # 压缩成功后的恢复请求：history 已含 authoritative summary，不追加伪造
    # HumanMessage。仅恢复卡使用；普通发送保持 False。
    resume: bool = False
    # Harness 跨请求恢复；与 compact resume 完全独立且互斥。
    harness_resume: bool = False
    # 用户在用量环里点「压缩上下文」：不追加 HumanMessage、不看触发线立即压缩，压完即结束，
    # 不调主模型。与两种 resume 互斥。
    compact_only: bool = False
    harness_plan_id: str = ""
    harness_revision: int = Field(default=0, ge=0)
    history: list[HistoryItem] | None = None
    model_key: str
    model_config_override: dict | None = None
    explicit_skills: list[str] | None = None
    skill_runtime_state: list[SkillRuntimeStateItem] | None = None
    image_attachments: list[ImageAttachment] | None = None
    chat_mode: str = "agent"
    # Harness（Agent Complex 档）编排开关；与 chat_mode 正交（契约见 docs/mode/会话模式与自动化任务边界.md §4）。
    # 缺省 False ≡ Agent Lite（ReAct）；生效判定走 mode_policy.resolve_harness（chat 强制无效 + config.harness_enabled 保底开关）。
    harness: bool = False
    plan_context: dict | None = None
    force_supervisor: bool = False
    # 旧 @ 通知链路已下线（改由 shares 分享）；字段保留并照常解析，旧版宿主仍会发送，
    # 删掉会让旧请求在严格校验下失败。sidecar 不再据此发任何网络请求。
    mention_users: list[str] | None = None
    code_references: list[CodeReferenceItem] | None = None
    office_references: list[OfficeReferenceItem] | None = None
    # 输入框里插件包裹的 ref 与说明（正文只留 `<plugin-chip:...>` 标记），进 head 的 references 键。
    plugin_chips: list[PluginChipItem] | None = None
    # 同事转发「引入当前对话」的只读引用（shares 契约）；只进上下文，不回写。
    share_references: list[ShareReferenceItem] | None = None
    # F1b-4：用户确认接手的同事请求（不可信，只进上下文）与触发来源；trigger_ref 只认白名单类型，
    # 生效时透传 DAB `extra.trigger_ref`，并把本轮工具权限上限收到「本地提交」（share_context）。
    colleague_request: ColleagueAgentRequest | None = None
    trigger_ref: TriggerRefItem | None = None
    enable_thinking: bool = True
    reasoning_effort: str | None = None
    # 无人值守模式（任务中心 agent 节点、对话定时轮，设计 §9.2）：审批按预声明权限档自动裁决、ask_user 短路。
    # 缺省 False，会话链路零影响。裁决单点在 agent/services/unattended_policy.py。
    unattended: bool = False
    # 无人值守权限档：read-only / workspace-write / full（非法值回落 read-only）。
    unattended_profile: str | None = None
    # 定时轮（scheduled_task）对应的宿主运行 id：宿主已校验认领与归属后透传，sidecar 只接收、不按它做判定。
    schedule_run_id: str | None = None
    # 无人值守工具白名单（越界即拒，不弹审批）。
    allowed_tools: list[str] | None = None
    # 宿主承诺认领后台子代理结论并唤醒下一轮（渠道回路）；仅在 unattended=True 时生效。
    host_background_wake: bool = False
    # 任务画布搭建专属管线；缺省 False，既有对话模式零影响。
    task_builder: bool = False
    # builder 所需节点 schema 与当前图快照；仅 task_builder=True 时消费。
    task_builder_context: TaskBuilderContext | None = None
    # Builder shell 审批策略：auto / once / always，仅任务画布显式下发；缺省 = 未设置，走通用安全确认。
    task_builder_shell_policy: str | None = None
    # 插件工作区发起 Agent 请求时由 Rust 宿主签发；严格 DTO 禁止额外字段。
    # 首个元素为用户当前聚焦的 primary 实例，其余为同时打开的其它工作区。
    plugin_bindings: list[PluginBinding] | None = None
    # 消费方能处理 `token_retract`（桌面会话）。为 False 时插件写动作之后的最终答案仍先缓冲、过了 plugin_guard 才外发——渠道回复已推到对端，撤不回来。
    retractable_text: bool = False
    # Rust Host 以当前用户配置权威覆盖；关闭时不得向模型暴露 plugin_pack。
    plugin_studio_enabled: bool = False
    host_capabilities: dict[str, str] | None = None  # 宿主能力快照；None = 旧宿主，按全部可用
    # 当前对话窗口对「Agent 执行安全确认」的覆盖；None 沿用全局设置，只作用于本轮请求。
    safety_confirmation: bool | None = None
    # 请求来自哪个面：local（桌面端会话，缺省）/ remote（渠道 headless 轮次）。
    # 只影响提示词——remote 时在 messages 最前插一条场景说明（对面看不到磁盘、没人能点确认）。
    # **不影响工具面**：两端 bind 同一组工具，否则 tools 指纹随面漂移会反复打掉 prompt cache。
    # 与 chat_mode / unattended 正交，未知值按 local 处理（默认最小面）。
    surface: str = "local"
    # 专注模式；带上即按专注处理（模式签名 agent:focus，走 Agent Lite 管线另加专注段）。
    focus: FocusContext | None = None
    # 办公室对话：宿主按对话绑定读出的团队快照（模式签名 agent:team），负责人当主 Agent。
    team: TeamTurnContext | None = None
    # CI/CD 对话：宿主按对话绑定的仓库取的每轮 CI/CD 事实（方案 §13.2），写进 head 的 `cicd` 键。
    cicd: dict[str, object] | None = None
    # 协作对话：宿主按 thread_link 查出的关系，写进 head 的 `co_conversations` / `lead_conversation`。
    thread_links: ThreadLinksContext | None = None
    # 待确定表适用范围（宿主判定）：eligible 时主 Agent 注册 question_* 工具并带 `question_rules`；缺失视为不适用。
    question_scope: QuestionScope | None = None
    # head 的 todos / opennow / recent_edits（方案 §4.1）。None = 调用方没上报，本轮不适用；
    # 空列表 = 已清空。前两项由前端上报，recent_edits 由宿主按写盘记录注入。
    todos: list[TodoSnapshotItem] | None = None
    open_files: list[OpenFileItem] | None = None
    recent_edits: list[str] | None = None
    # 宿主在历史以被中断的那一轮结尾时填入；只随这一次请求下发。
    interrupt: InterruptRecord | None = None
    # 前端持久化的 prompt-cache 阶段。历史 trim 等发生在 Sidecar 之外的结构
    # 边界由前端递增后带回；Sidecar 内部边界在 AgentState 中继续递增。
    cache_epoch: int = Field(default=1, ge=1)
    # 与 cache_epoch 一并由调用方持久化回传；空串表示没有上一轮记录。
    previous_structure_fingerprint: str = ""
    previous_scope_fingerprint: str = ""
    # 上一轮完整模型槽位配置摘要；用于在任何 compact/LLM 调用前裁决模型边界。
    previous_model_config_fingerprint: str = ""
    # 上一轮由 Sidecar 返回并由调用方持久化的解析后模式签名；空串表示没有上一轮记录。
    mode_signature: str = ""
    # 显式模式边界采用 Sidecar-owned increment：True 时 cache_epoch 必须仍是边界前基准值，Sidecar 在所有 LLM 调用前准确 +1；调用方严禁预增。
    mode_boundary: bool = False
    # 前端/Host 已重写历史前缀，但仍携带边界前 cache_epoch；统一 Coordinator 在首次 LLM 调用前与其它预检原因合并为一次 +1。
    history_boundary: bool = False
    # usage 分段标识仅进入请求 ContextVar / AgentState；阶段一不写 usage DB。
    usage_segment_id: str | None = None
    # 分叉对话仍处于继承来的 epoch 时，provider 缓存键按父对话身份派生。
    cache_affinity: CacheAffinity | None = None

    @field_validator("model_key", mode="before")
    @classmethod
    def validate_model_key(cls, value: object) -> str:
        return require_concrete_model_key(value)

    @field_validator("todos", "open_files", "recent_edits", mode="before")
    @classmethod
    def clip_workspace_lists(cls, value: object, info: ValidationInfo) -> object:
        """head 只取前几项；超长的上报截断而不是拒绝，免得整轮请求失败。"""
        if not isinstance(value, list):
            return value
        if info.field_name == "open_files":
            value = [
                item for item in value if not (isinstance(item, dict) and len(str(item.get("path"))) > PATH_MAX_CHARS)
            ]
        elif info.field_name == "recent_edits":
            value = [item for item in value if not (isinstance(item, str) and len(item) > PATH_MAX_CHARS)]
        return value[: WORKSPACE_LIST_LIMITS[info.field_name]]

    @model_validator(mode="after")
    def validate_resume_modes(self) -> MessageRequest:
        if self.resume and self.harness_resume:
            raise ValueError("resume and harness_resume are mutually exclusive")
        if self.harness_resume and not self.harness_plan_id:
            raise ValueError("harness_plan_id is required for Harness resume")
        if self.compact_only and (self.resume or self.harness_resume or self.system_origin):
            raise ValueError("compact_only cannot be combined with resume or system_origin")
        refs = self.question_answers or []
        if self.system_origin != SYSTEM_ORIGIN_QUESTION_ANSWER:
            if refs:
                raise ValueError("question_answers requires system_origin question_answer")
        elif not refs or len(refs) > QUESTION_ANSWERS_MAX or not self.content.strip():
            raise ValueError(f"question_answer turns need an answer body and 1..={QUESTION_ANSWERS_MAX} question refs")
        return self


class ThreadTitleGenerateRequest(BaseModel):
    """`POST /thread-title/generate` 请求体：基于首轮用户消息生成会话短标题。"""

    first_user_message: str
    model_key: str
    ui_locale: str = "zh-CN"
    #: 被命名的对话 ID；DAB 据此把生成的标题写回该对话。
    thread_id: str | None = None

    @field_validator("model_key", mode="before")
    @classmethod
    def validate_model_key(cls, value: object) -> str:
        return require_concrete_model_key(value)


class ThreadTitleGenerateResponse(BaseModel):
    """自动命名生成结果。"""

    title: str


class CancelStreamRequest(BaseModel):
    """`POST /cancel` 请求体；只接受宿主经管道自己发的请求，详见
    `app.api.transport.require_host_internal`。
    """

    thread_id: str
    stream_id: str | None = None


class CancelSubagentRequest(BaseModel):
    """`POST /cancel-subagent` 请求体：只中止主对话 `thread_id` 下的某个子任务。

    `worker_id` 即该次 `subagent_tool` 调用的 tool_call_id（`worker_*` 事件里的同名字段）。
    """

    thread_id: str
    worker_id: str


class ToolApprovalRequest(BaseModel):
    """`POST /tool-approval` 请求体；HITL（human-in-the-loop）授权工具调用。

    `session_wide=True` 时把许可记录在会话级缓存，避免单会话内反复弹窗；
    `session_scope` 选放行档次：`category` 只买断同类确认，`turn` 买断本轮所有
    允许总放行的类别（例外见 `file_approval.TURN_WIDE_EXCLUDED_SESSION_KEYS`）。
    """

    approval_id: str
    approved: bool
    tool_name: str = ""
    session_wide: bool = False
    session_scope: Literal["category", "turn"] = "category"
    #: 用户在确认卡上改过的参数（目前只有 `conversation create` 的 `model`）；
    #: sidecar 按工具白名单过滤后再校验，见 `app.agent.services.approval_edits`。
    edits: dict[str, Any] | None = None


class AnswerQuestionRequest(BaseModel):
    """`POST /answer-question` 请求体；HITL `ask_user_question` 的回答。"""

    question_id: str
    answer: str


class TaskGraphOperationResultRequest(BaseModel):
    """`POST /task-graph-operation-result` 的画布 RPC 应答。"""

    operation_id: str
    success: bool
    # Host command 用字符串承载 JSON，避免跨进程 serde_json::Value 黑盒契约。
    result_json: str | None = None
    error: str = ""
