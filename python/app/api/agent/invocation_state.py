"""交给 LangGraph 的那一份：`GraphInvocation` 与 `initial_state` 的字段表（自 `invocation.py` 拆出）。

`prepare_invocation()` 算出本轮各项取值后交到这里落成 state，这里不读宿主、不做判定。

**LangGraph 入参 1:1 不变**：`initial_state` 的字段集合、默认值和先后顺序都在 `build_initial_state`
这一处；任何字段添加都先来这里改。
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

from app.agent.constants import HARNESS_STATE_SCHEMA_VERSION
from app.agent.context.context_cycle import ContextCycle
from app.agent.context.project_instructions import ProjectInstructionsIssue, ProjectInstructionsSnapshot
from app.agent.harness_protocol import resume_state_update
from app.agent.prompts.definition import HEAD_VALUES_STATE_KEY, SEEN_STATE_KEY
from app.agent.services.host_capability_policy import HOST_CAPABILITIES_KEY
from app.agent.services.mode_policy import normalize_surface
from app.config import config
from app.skills.registry import SkillRegistry
from app.task_builder.constants import normalize_optional_shell_policy
from app.tools.memory_tools import LongTermMemory

from .contracts import MessageRequest, focus_state, question_state


@dataclass(slots=True)
class GraphInvocation:
    """一次"准备好喂给 LangGraph 的请求"。

    - `requested_model_key`：调用方显式指定的真实 model_key；
    - `model_config`：`_build_model_config` 输出的 slot → model_key 映射；
    - `chat_mode`：`"plan"` / `"agent"` / `"chat"`（只读会话）；
    - `confirmed_plan`：plan 模式下用户已确认的方案，None 表示"不预置 plan"；
    - `effective_content`：`req.content` 经 `decorate_request_with_plan`
      改写后的最终用户输入；
    - `messages`：LangChain 形态的 history + current 列表；
    - `initial_state` / `config_dict`：直接交给 `graph.ainvoke` /
      `open_graph_run`；
    - `definition_state`：本轮用户消息的 definitionState，与 `effective_content`
      一起回传前端写进该用户段；续跑请求没有用户消息，为 None。
    """

    req: MessageRequest
    requested_model_key: str
    model_config: dict[str, str]
    chat_mode: str
    confirmed_plan: dict[str, Any] | None
    effective_content: str
    messages: list[Any]
    plan_conversation_id: str = ""
    initial_state: dict[str, Any] = field(default_factory=dict)
    config_dict: dict[str, Any] = field(default_factory=dict)
    project_instruction_issues: list[ProjectInstructionsIssue] = field(default_factory=list)
    definition_state: dict[str, Any] | None = None


def declared_skill_tools(skill_names: Iterable[str], skill_registry: SkillRegistry) -> list[str]:
    """这些 Skill 声明的 allowed-tools 合并去重后的有序清单。"""
    return sorted(
        {
            tool_name
            for skill_name in skill_names
            if (skill_meta := skill_registry.get(skill_name)) is not None
            # allowed-tools 是 SKILL.md frontmatter 的可选字段，不写就是 None
            # （见 skills/loader.py），语义是「该 skill 不额外放宽工具审批」。
            # 少了这层兜底，`#` 召唤任何没声明该字段的 skill 都会让整个请求 500。
            for tool_name in (skill_meta.allowed_tools or ())
        }
    )


@dataclass(frozen=True, slots=True)
class TurnStateInputs:
    """`prepare_invocation()` 为本轮算出、要落进 `initial_state` 的取值。"""

    req: MessageRequest
    messages: list[Any]
    active_skills: list[str]
    explicit_skills: list[str]
    definition_seen: dict[str, str] | None
    head_values: dict[str, str]
    skill_runtime: dict[str, Any]
    skill_allowed_tools: list[str]
    subagent_catalog: str
    context_cycle: ContextCycle | None
    model_config: dict[str, str]
    model_supports_vision: bool
    long_term_memory: LongTermMemory
    project_instructions: ProjectInstructionsSnapshot
    active_instruction_content: str
    active_instruction_snapshots: list[dict[str, Any]]
    instruction_bundle_fingerprint: str
    #: 本轮规则取自代码引用所在范围，而不是工作区根。
    instructions_from_references: bool
    chat_mode: str
    harness: bool
    failover_fields: dict[str, Any]
    token_calibration: dict[str, Any]
    plugin_bindings: list[dict[str, Any]]
    hook_context_patches: list[str]
    hook_run_records: list[dict[str, Any]]
    cache_epoch: int
    structure_fingerprint: str
    model_config_fingerprint: str
    mode_signature: str
    boundary_reasons: list[str]
    scope_snapshot: dict[str, Any]
    scope_fingerprint: str
    scope_changed: bool
    cache_snapshot: dict[str, Any]
    resume_snapshot: dict[str, Any] | None


def build_initial_state(turn: TurnStateInputs) -> dict[str, Any]:
    """本轮的 `initial_state`；续跑 Harness 时在其上还原权威快照。"""
    req = turn.req
    initial_state: dict[str, Any] = {
        "messages": turn.messages,
        "tool_results": [],
        "active_skills": turn.active_skills,
        "explicit_skills": turn.explicit_skills,
        SEEN_STATE_KEY: turn.definition_seen,
        HEAD_VALUES_STATE_KEY: turn.head_values,
        "invoked_skills": turn.skill_runtime,
        "skill_allowed_tools": turn.skill_allowed_tools,
        "turn_skill_allowed_tools": turn.skill_allowed_tools,
        "subagent_catalog": turn.subagent_catalog,
        "context_cycle": turn.context_cycle.to_payload() if turn.context_cycle is not None else None,
        "iteration": 0,
        "max_iterations": config.max_iterations,
        "model_config": turn.model_config,
        "model_supports_vision": turn.model_supports_vision,
        "force_supervisor": False,
        "enable_thinking": req.enable_thinking,
        "reasoning_effort": req.reasoning_effort,
        "long_term_memory": turn.long_term_memory.full,
        "long_term_memory_deep": turn.long_term_memory.deep,
        "project_agent_instructions": turn.active_instruction_content,
        "project_agent_instructions_fingerprint": turn.instruction_bundle_fingerprint,
        "project_agent_instructions_source": {
            "path": turn.project_instructions["source_path"],
            "kind": (
                "referenced_scope_bundle"
                if turn.instructions_from_references
                else turn.project_instructions["source_kind"]
            ),
            "byte_count": len(turn.active_instruction_content.encode("utf-8")),
        },
        "project_instructions_snapshot": turn.project_instructions,
        "project_instruction_active_snapshots": turn.active_instruction_snapshots,
        "project_instruction_active_bundle_fingerprint": turn.instruction_bundle_fingerprint,
        "project_instruction_index": list(turn.project_instructions.get("index") or []),
        "project_instruction_index_revision": str(turn.project_instructions.get("index_revision") or ""),
        "project_instruction_index_complete": bool(turn.project_instructions.get("index_complete", True)),
        "project_instruction_refresh_count": 0,
        "project_instruction_shell_working_directories": {},
        # 工具策略维度:"chat" 时 agent_node bind 前过滤为只读白名单、
        # tool_node 执行层守门;"plan" 不进图(routes 提前分叉),进图时
        # mode_policy.resolve_mode 把它当 agent 处理。
        "chat_mode": turn.chat_mode,
        # 编排维度(与 chat_mode 正交):resolve_harness 是生效判定单一来源
        # (chat 强制无效 + config.harness_enabled 进程级保底开关 + 琐碎输入
        # 回落)。琐碎判定用**原始** req.content(effective_content 已被 plan
        # 装饰/代码引用改写);已确认 plan 是明确任务上下文,传 None 跳过该闸
        # ——用户对 plan 卡片回"好的"不该被判琐碎。
        "harness": turn.harness,
        "recoverable_model_failure": False,
        "recoverable_context_failure": False,
        **turn.failover_fields,
        "compact_failure_count": 0,
        **turn.token_calibration,
        "manual_compact": req.compact_only,
        "surface": normalize_surface(req.surface),
        "harness_schema_version": HARNESS_STATE_SCHEMA_VERSION,
        "harness_resumed": False,
        "harness_revision": 0,
        "plan_id": "",
        "plan_todos": [],
        "execution_todos": {},
        "task_brief": "",
        "current_todo_index": 0,
        "review_feedback": "",
        "review_retry_count": 0,
        "reviewed_tool_results_count": 0,
        "current_todo_checkpoint": None,
        "current_evidence_manifest": None,
        "todo_submissions": {},
        "review_history": {},
        "final_summary": "",
        # 无人值守（任务中心 agent 节点，§9.2）：tool_node 复制进 metadata，
        # 审批入口单点分派；ask_user 经 current_unattended ContextVar 短路。
        "unattended": bool(req.unattended),
        "unattended_profile": req.unattended_profile,
        "unattended_allowed_tools": list(req.allowed_tools or []),
        "host_background_wake": bool(req.unattended and req.host_background_wake),
        # 任务画布副驾是请求级专属管线，不扩展 chat_mode wire 枚举；context 经 Pydantic 校验后以普通 dict 放入 state。
        "task_builder": bool(req.task_builder),
        "task_builder_context": req.task_builder_context.model_dump() if req.task_builder_context else None,
        "task_builder_shell_policy": normalize_optional_shell_policy(req.task_builder_shell_policy),
        "plugin_bindings": turn.plugin_bindings,
        "retractable_text": bool(req.retractable_text),
        **focus_state(req.focus),
        "cicd_conversation": req.cicd is not None,
        **question_state(req.question_scope),
        "team": req.team.to_state(req.content) if req.team is not None else None,
        "team_thread_id": req.thread_id if req.team is not None else None,
        "hook_context_patches": turn.hook_context_patches,
        "hook_run_records": turn.hook_run_records,
        "hook_finalize_attempted": False,
        "hook_finalize_reason": "",
        "hook_finalize_result": "",
        "plugin_studio_enabled": req.plugin_studio_enabled,
        # 宿主能力快照：bind 时隐藏宿主做不到的工具（周期内按周期起点冻结值），执行层按实时值拒绝。
        HOST_CAPABILITIES_KEY: req.host_capabilities,
        "safety_confirmation_override": req.safety_confirmation,
        "plugin_guard_status": "",
        "plugin_guard_retry_count": 0,
        "cache_epoch": turn.cache_epoch,
        "structure_fingerprint": turn.structure_fingerprint,
        "model_config_fingerprint": turn.model_config_fingerprint,
        "mode_signature": turn.mode_signature,
        "cache_boundary_reasons": turn.boundary_reasons,
        "usage_segment_id": req.usage_segment_id,
        "scope_snapshot": turn.scope_snapshot,
        "scope_fingerprint": turn.scope_fingerprint,
        "scope_changed": turn.scope_changed,
        "cache_epoch_announced": False,
        "cache_snapshot": turn.cache_snapshot,
    }
    if turn.resume_snapshot is not None:
        initial_state.update(resume_state_update(turn.resume_snapshot))
        # resume_state_update 还原权威快照；本次请求新建的 resume/cache 与当前
        # scope 边界必须最后覆盖，防止旧快照值把新 epoch 或最新 scope 写回去。
        initial_state.update(
            {
                "cache_epoch": turn.cache_epoch,
                "structure_fingerprint": turn.structure_fingerprint,
                "scope_snapshot": turn.scope_snapshot,
                "scope_fingerprint": turn.scope_fingerprint,
                "scope_changed": turn.scope_changed,
            }
        )
    return initial_state
