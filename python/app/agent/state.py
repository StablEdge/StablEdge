"""Agent state definition — ReAct architecture."""

from __future__ import annotations

from typing import Annotated

from typing_extensions import TypedDict

from app.agent.context.tokens import estimate_messages_tokens
from app.agent.runtime.reducers import REMOVE_ALL_MESSAGES, add_messages
from app.agent.services.tool_call_utils import extract_usage
from app.primitives.messages import BaseMessage, RemoveMessage
from app.runtime.context import PluginBinding


class ToolResult(TypedDict):
    tool_call_id: str
    tool_name: str
    tool_input: dict
    output: str
    success: bool
    duration_ms: int


class InvokedSkillInfo(TypedDict, total=False):
    """Structured Skill runtime metadata; never stores Skill body text."""

    skill_name: str
    fingerprint: str
    loaded_section_ids: list[str]
    last_used_at: float
    is_fork: bool


class TodoEvidence(TypedDict, total=False):
    schema_version: int
    todo_id: str
    cursor_start: int
    cursor_end: int
    files_changed: list[dict]
    artifacts_created: list[dict]
    commands_run: list[dict]
    tests: list[dict]
    tool_failures: list[dict]


class TodoCheckpoint(TypedDict, total=False):
    schema_version: int
    plan_id: str
    todo_id: str
    index: int
    content: str
    status: str
    acceptance_criteria: list[str]
    expected_artifacts: list[str]
    verification: list[str]
    evidence: TodoEvidence
    completed_actions: list[str]
    pending_actions: list[str]
    modified_files: list[str]
    artifacts: list[str]
    verification_results: list[dict]
    unresolved_issues: list[str]
    evidence_cursor: int
    last_submission_id: str
    review_feedback: str


class AgentState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]
    tool_results: list[ToolResult]
    # 本轮在 tool_results 里的起点：可复用子代理续跑时带着上一轮的结果，只比对之后的（缺省 0）。
    turn_tool_results_start: int
    active_skills: list[str]
    explicit_skills: list[str]
    invoked_skills: dict[str, InvokedSkillInfo]
    skill_allowed_tools: list[str]
    iteration: int
    max_iterations: int
    model_config: dict[str, str]
    # 当前 agent 槽模型是否原生支持图片输入（DAB model profile 的
    # `supports_multimodal`）。它是多模态 loop 的唯一闸门：决定工具面
    # （view_image vs analyze_image/analyze_images）、file/browser 规则分支，
    # 以及 tool_node 是否把截图路径自动注入为原生图片块。子图（fork skill /
    # subagent）由父图显式传入；缺省 False = 非多模态行为。
    model_supports_vision: bool
    force_supervisor: bool
    # 深度思考开关：True（默认）时若 reasoning_effort 有值则绑定
    # thinking="enabled"+reasoning_effort，否则不注入由模型默认；False 则绑定
    # thinking="disabled" 强制关闭思考。
    enable_thinking: bool
    # 用户选定的思考强度档位 id（public-models thinking_efforts 之一）；
    # None 时省略，由后端宽松回落到模型默认档。
    reasoning_effort: str | None
    last_api_usage: dict
    last_usage_message_index: int
    context_token_estimate: int
    # 字符估算的会话校准（`token_calibration`，键即 config.TOKEN_ESTIMATE_STATE_KEY）：
    # {model, ratio, samples}。压缩清锚点时保留；缺省按默认比例。
    token_estimate_calibration: dict
    # 每轮对话开始时由 prepare_invocation 注入；供 PromptBuilder 拼 system prompt。
    long_term_memory: str
    # 同一次读取的深刻记忆部分，供规划节点使用（不含经验目录）。
    long_term_memory_deep: str
    # 会话模式（mode_policy 单一来源）："chat" 时工具在 bind 前过滤为只读
    # 白名单并由 tool_node 守门；缺省/其它值按 "agent" 全量工具处理，
    # 子图（fork skill / subagent）不注入本键 → 天然回落 agent。
    chat_mode: str
    # ---- Harness（Agent Complex 档）编排维度 ----
    # 与 chat_mode 正交（契约见 docs/mode/会话模式与自动化任务边界.md §4）：
    # UI 三档 Chat / Agent Lite / Agent Complex 映射 mode × harness 两开关。
    # 缺省 False ≡ 现行 ReAct（Lite），子图不注入本键 → 天然回落 Lite。
    # 生效判定单一来源：mode_policy.resolve_harness（chat 强制无效 +
    # config.harness_enabled 进程级保底开关）。
    harness: bool
    harness_resumed: bool
    harness_revision: int
    # 压缩 handoff 已提交但主模型失败；路由必须直接结束，不能误入 harness review。
    recoverable_model_failure: bool
    recoverable_context_failure: bool
    # 主模型失败后本轮切到的兜底模型与本轮已失败的模型（model_failover 轮内粘滞；每轮重置）。
    failover_model: str
    failover_tried_models: list[str]
    # 粘滞期间下次回试主模型的时间（time.time()；见 primary_recheck）。
    failover_recheck_at: float
    compact_failure_count: int
    # 用户主动压缩：本轮只压缩、不调主模型（见 nodes/manual_compact.py）。
    manual_compact: bool
    # 请求来源面（mode_policy.SURFACE_*）。渠道 headless 轮次没有前端认领轮后结果，不启动后台压缩。
    surface: str
    # start 产出：结构化 todos（[{id, content, status}]）与任务说明书文本
    # （随系统消息 head 的 task 键发出，不进 system）。
    harness_schema_version: int
    plan_id: str
    plan_todos: list[dict]
    # Executor 针对每个 Planner L1 todo 维护的细粒度 L2 清单。
    # key 为 Planner todo id；item wire 语义与 Agent Lite todo_write 对齐。
    execution_todos: dict[str, list[dict]]
    task_brief: str
    # 主循环当前执行的 todo 下标；review pass 后推进。
    current_todo_index: int
    # 最近一次 review fail 的反馈（诊断用；回流主循环的是一条短消息）。
    review_feedback: str
    # 当前 todo 的 review fail 重试计数；超 MAX_REVIEW_RETRIES 强制 pass。
    review_retry_count: int
    # review 证据游标：上次验收时 tool_results 的长度，本次只摘要其后新增
    # 的工具结果（铁律：review 不读全量 messages，证据来自 tool_results）。
    reviewed_tool_results_count: int
    current_todo_checkpoint: TodoCheckpoint | None
    current_evidence_manifest: TodoEvidence | None
    todo_submissions: dict[str, list[dict]]
    review_history: dict[str, list[dict]]
    # end 节点产出；只写独立键，不进 messages（铁律：辅助节点不占主流）。
    final_summary: str
    # ---- 无人值守（任务中心 agent 节点，设计 §9.2） ----
    # 缺省 False（子图不注入 → 天然回落在场模式）；裁决单点
    # unattended_policy，tool_node 复制进 metadata 供审批入口分派。
    unattended: bool
    unattended_profile: str | None
    unattended_allowed_tools: list[str]
    host_background_wake: bool
    # ---- 任务画布搭建 Agent（与全部对话模式隔离）----
    task_builder: bool
    task_builder_context: dict | None
    task_builder_shell_policy: str | None
    # Rust 宿主签发的插件请求绑定（首个为聚焦的 primary，可为空列表）；
    # 只用于受控 prompt 与 workspace 工具。
    plugin_bindings: list[PluginBinding]
    # 消费方能处理 token_retract；只决定流式外发策略，图节点不读。
    retractable_text: bool
    # Host 权威插件创作模式；仅开启时允许模型看到/执行 plugin_pack。
    plugin_studio_enabled: bool
    # 宿主能力快照（`MessageRequest.host_capabilities`）；None = 旧宿主，按全部可用。见 host_capability_policy。
    host_capabilities: dict[str, str] | None
    # 当前对话窗口对安全确认总开关的覆盖；None = 沿用全局 `agent_safety_confirmation_enabled`。
    safety_confirmation_override: bool | None
    # 插件绑定轮次的确定性证据门禁；禁止模型用文本模拟 Tool 成功。
    plugin_guard_status: str
    plugin_guard_retry_count: int
    # 专注模式：None = 普通对话；否则为用户手写的 system prompt（可为空串）。
    focus_system_prompt: str | None
    # 专注盯着的应用内终端（`FocusTerminal` 的 dict 形态）；普通对话为空。
    focus_terminals: list[dict]
    # 专注对话绑了远程投送：结论会转到手机上，远端靠确认码批准高危命令。
    focus_remote: bool
    # CI/CD 对话（宿主下发了 `cicd` 上下文）：system 加 CI/CD 指引，cicd / secret_env 不延迟加载。
    cicd_conversation: bool
    # 待确定表适用（宿主下发 `question_scope.eligible`）：主 Agent 注册 question_* 并带 `question_rules`。
    question_eligible: bool
    # 办公室对话：宿主下发的团队快照（dict 形态，含本轮 direct_task）；None = 普通对话。
    team: dict | None
    # 团队快照的权威归属 thread；普通对话为 None。消费团队 prompt / 记忆 / 工具时
    # 必须与请求级 current_thread_id 一致，防止状态或 metadata 复用造成跨对话污染。
    team_thread_id: str | None
    # 独立 Hook Runtime：上下文补丁与审计状态；不保存证据正文。
    hook_context_patches: list[str]
    hook_run_records: list[dict]
    hook_finalize_attempted: bool
    hook_finalize_reason: str
    hook_finalize_result: str
    # Prompt cache 阶段及当前可缓存结构摘要。普通消息追加不递增；compact、
    # scope、progressive skill、工具结构或模型结构变化时递增。
    cache_epoch: int
    structure_fingerprint: str
    model_config_fingerprint: str
    mode_signature: str
    cache_boundary_reasons: list[str]
    usage_segment_id: str | None
    scope_snapshot: dict
    scope_fingerprint: str
    scope_changed: bool
    cache_epoch_announced: bool
    cache_snapshot: dict
    # 本轮所在的上下文周期（`ContextCycle.to_payload()`）：首次模型调用时从 Host 读取或新建，
    # 轮内复用；压缩后锚点变化会换成新周期。
    context_cycle: dict | None
    # 轮初的技能推荐工具，已写进用户消息 head 的 skills 键；system 只补轮内的变化。
    turn_skill_allowed_tools: list[str]
    # 模型此刻看到的各 head 键取值指纹（`definition.SEEN_STATE_KEY`）：历史叠加本轮 head，
    # 轮内 reminder 与系统消息写出后推进。只有分段管线的主对话有。
    definition_seen: dict[str, str]
    # 轮初 head 里非快照键的取值（`definition.HEAD_VALUES_STATE_KEY`）；压缩丢掉 head 后据此补发。
    definition_head_values: dict[str, str]
    # 独立子代理稳定的缓存会话 ID（`subagent_cache.SUBAGENT_CACHE_NAMESPACE_KEY`），每次 run 由 delegate 写入，不入实例记忆。
    subagent_cache_namespace: str
    # Host 在每个用户轮次开始前自动发现并冻结；不是 Agent Tool。
    project_agent_instructions: str
    project_agent_instructions_fingerprint: str
    project_agent_instructions_source: dict
    project_instructions_snapshot: dict
    # 当前 LLM 调用只注入即将操作路径适用的规则 bundle；切换 sibling 时整体替换，
    # 不把旧 sibling 正文留在持久 ToolMessage 中。
    project_instruction_active_snapshots: list[dict]
    project_instruction_active_bundle_fingerprint: str
    # 本轮判定为已在上下文里送达、因而放行的规则集指纹；执行前复核没有消息可查，靠它认出来。
    project_instruction_delivered_rulesets: list[str]
    project_instruction_index: list[dict]
    project_instruction_index_revision: str
    project_instruction_index_complete: bool
    project_instruction_refresh_count: int
    project_instruction_shell_working_directories: dict[str, str]


def build_agent_state_update(
    response: BaseMessage,
    current_messages: list[BaseMessage],
    compacted: bool,
    iteration: int,
) -> dict:
    """Assemble the reducer-aware state delta after an agent model response."""
    update: dict = {"iteration": iteration + 1}
    if compacted:
        update["messages"] = [
            RemoveMessage(id=REMOVE_ALL_MESSAGES),
            *current_messages,
            response,
        ]
        update["last_api_usage"] = {}
        update["last_usage_message_index"] = -1
    else:
        update["messages"] = [response]

    usage = extract_usage(response)
    if usage:
        update["last_api_usage"] = usage
        update["last_usage_message_index"] = len(current_messages)
    update["context_token_estimate"] = estimate_messages_tokens([*current_messages, response])
    return update
