"""Delegation input schema, identifiers and initial state（最终答案的截断见 ``delegate_result``）。"""

from __future__ import annotations

import hashlib
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from app.agent.context.subagent_cache import SUBAGENT_CACHE_NAMESPACE_KEY
from app.agent.model_slots import SLOT_AGENT
from app.agent.services.repeat_failure_guard import TURN_TOOL_RESULTS_START_KEY
from app.agent.services.unattended_policy import META_UNATTENDED, META_UNATTENDED_ALLOWED_TOOLS, META_UNATTENDED_PROFILE
from app.agent.slot_effort import ENABLE_THINKING_KEY, REASONING_EFFORT_KEY, SUBAGENT_SLOTS, slot_effort
from app.agent.subagents import (
    SUBAGENT_ANALYST,
    SUBAGENT_BUILDER,
    SUBAGENT_OPERATOR,
    SUBAGENT_QUICK,
    SUBAGENT_RESEARCHER,
)
from app.primitives.messages import HumanMessage
from app.tools.delegate_constants import (
    SUBAGENT_ACTION_REPLY,
    SUBAGENT_ACTION_RUN,
    SUBAGENT_DEFAULT_RECURSION_LIMIT,
    SUBAGENT_DIALOG_ACTIONS,
    SUBAGENT_INTEGRATION_BRANCH,
    SUBAGENT_MIN_RECURSION_LIMIT,
    SUBAGENT_RECURSION_PER_ITERATION,
    SUBAGENT_STRATEGY_MERGE,
    SUBAGENT_STRATEGY_SQUASH,
    SUBAGENT_TITLE_MAX_CHARS,
    SUBAGENT_WORKSPACE_DIRECT,
    SUBAGENT_WORKSPACE_SANDBOX,
)
from app.tools.delegate_description import subagent_tool_description
from app.tools.delegate_result import MAX_SUBAGENT_RESULT_CHARS
from app.tools.delegate_thinking import SubagentThinking

SUBAGENT_THREAD_PREFIX = "subagent-"


class _SubagentInput(BaseModel):
    action: Literal[
        "list",
        "run",
        "reset",
        "steer",
        "message",
        "reply",
        "branch_create",
        "branch_list",
        "branch_merge",
        "branch_delete",
        "integration_apply",
        "save_report",
    ] = Field(
        default=SUBAGENT_ACTION_RUN,
        description="Operation: list lists agents, run runs an agent, reset resets an instance; "
        "steer adds requirements to a running subagent (without interrupting it), message asks a delivered subagent one follow-up round "
        "(it answers with all its earlier context), reply answers a question a subagent asked via ask_main; "
        "branch_create / branch_list / branch_merge / branch_delete / integration_apply are the branch workflow (see description); "
        "save_report copies one of this chat's subagent reports into the project (docs/subagent-reports/) so other chats can read it",
    )
    name: str = Field(
        default=SUBAGENT_RESEARCHER,
        description=f"Subagent type: {SUBAGENT_RESEARCHER} (read-only research, writes a report), {SUBAGENT_QUICK} (read-only quick lookup, returns the conclusion directly), "
        f"{SUBAGENT_ANALYST} (like researcher, and the user can also discuss with it directly), {SUBAGENT_OPERATOR} (can edit files and run commands) "
        f"or {SUBAGENT_BUILDER} (larger changes, writes a report, and the user can also discuss with it directly)",
    )
    worker_id: str = Field(
        default="",
        description="Target subagent for steer / message / reply / save_report: the worker_id from the dispatch result or delivered conclusion",
    )
    message: str = Field(
        default="", description="The added requirement for steer, the follow-up for message, or the answer for reply"
    )
    question_id: str = Field(
        default="", description="For reply, the question_id given in the question, so you answer the right one"
    )
    inherit_context: bool = Field(
        default=False,
        description="Whether to carry memory; default false, and keep false for almost all tasks. false: the subagent starts from a blank context, "
        "so task must spell out the background. true: the subagent inherits the full conversation you currently see, and task only says what this branch does; "
        "every request it makes carries the whole main conversation (cache reads apply, but the longer the main conversation and the longer it runs, the more it costs), "
        "so use it only for tasks that depend on the main conversation's background and are hard to write into task. "
        "Tasks that run many rounds or produce lots of intermediate output, such as scanning a codebase or multi-source research, must use false",
    )
    workspace: Literal["", "sandbox", "direct"] = Field(
        default="",
        description=f"Writable subagents only. {SUBAGENT_WORKSPACE_SANDBOX} (default): edits on a sandbox branch, can run in parallel; "
        f"{SUBAGENT_WORKSPACE_DIRECT}: writes the main workspace directly, one at a time per conversation, needs instance_id",
    )
    isolated: bool = Field(
        default=False,
        description='Legacy form; true equals workspace="sandbox". Do not pass together with workspace="direct"',
    )
    branch: str = Field(
        default="",
        description=f"Short branch name. run: the writable subagent edits on this branch created in this conversation ({SUBAGENT_INTEGRATION_BRANCH} means the integration branch); "
        "when omitted a task-… branch is created automatically. branch_create / branch_merge / branch_delete: the target branch",
    )
    repo: str = Field(
        default="",
        description="Repository path (relative to the execution root, e.g. app or libs/core); use it when the execution root is the parent of several repositories. "
        "branch_create and writable run: the sandbox is created in this repository; integration_apply, branch_delete, "
        f'run(branch="{SUBAGENT_INTEGRATION_BRANCH}"): picks one when this conversation has integration branches in several repositories. '
        "When omitted the host infers it; if it cannot, it returns repo_required with candidates",
    )
    issue_id: str = Field(
        default="",
        description="Pass the task id when a writable run is dispatched for a task (issue): without branch, the automatic branch name includes the task id, "
        "and after merge or commit the host links the branch and commits to that task",
    )
    base: str = Field(
        default="", description="Starting point for branch_create (branch name or commit); defaults to the current HEAD"
    )
    include_uncommitted: bool = Field(
        default=False,
        description="For branch_create, make the main workspace's uncommitted changes the first commit on the branch",
    )
    strategy: Literal["merge", "squash"] = Field(
        default=SUBAGENT_STRATEGY_MERGE,
        description=f"How branch_merge merges: {SUBAGENT_STRATEGY_MERGE} (default, keeps individual commits) or {SUBAGENT_STRATEGY_SQUASH}",
    )
    commit: bool = Field(
        default=False,
        description="For integration_apply, commit directly to the current branch (needs user approval); default false writes without committing",
    )
    target_branch_override: bool = Field(
        default=False,
        description="Pass true after integration_apply returned base_branch_changed and the user agreed to apply to the current branch",
    )
    title: str = Field(
        default="",
        description="For run: short label shown to the user, in the user's language, up to 15 Chinese characters or "
        "10 English words, summarizing what this branch does; display only, never sent to the subagent",
    )
    task: str = Field(
        default="", description="Complete, self-contained instructions for the subagent, written in the user's language"
    )
    instance_id: str | None = Field(
        default=None,
        description='Stable instance ID; required for reset and for writable run with workspace="direct", optional otherwise',
    )
    wait: bool = Field(
        default=False,
        description="Whether run blocks until the conclusion arrives. Default false: the subagent runs in the background and the call returns at once; the conclusion is delivered automatically later. "
        "Set true only when your next step needs its conclusion immediately and you have nothing else to do",
    )
    hold: bool = Field(
        default=False,
        description="Optional for reply: true does not answer, it only extends the wait on that question to 10 minutes, "
        "so you can ask the user with ask_user first and then answer with reply. Do not pass it when the user is not needed",
    )
    # ---- run 的单项覆盖（可选，不填用预设默认值，见 list 返回的 presets）----
    deliver: Literal["", "inline", "document"] = Field(
        default="", description="Override delivery: inline returns the conclusion directly, document writes a report"
    )
    steerable: bool | None = Field(
        default=None, description="Override: whether it accepts steer requirements while running"
    )
    dialog: bool | None = Field(
        default=None, description="Override: whether it can ask via ask_main and take message follow-ups after delivery"
    )
    interactive: bool | None = Field(
        default=None, description="Override: whether the user can chat with it directly in its tab after delivery"
    )
    tier: Literal["", "fast", "standard", "deep"] = Field(
        default="",
        description="Override the model tier: fast / standard / deep. Omit by default (uses the preset tier); "
        "override only when the task is clearly simpler or harder than the preset. Cannot be passed with memory",
    )

    @model_validator(mode="after")
    def validate_action_fields(self) -> _SubagentInput:
        if self.action == SUBAGENT_ACTION_RUN and not self.task.strip():
            raise ValueError("run 操作必须提供非空 task")
        holding = self.action == SUBAGENT_ACTION_REPLY and self.hold
        if self.action in SUBAGENT_DIALOG_ACTIONS and not self.message.strip() and not holding:
            raise ValueError(f"{self.action} 操作必须提供非空 message")
        if self.isolated and self.workspace == SUBAGENT_WORKSPACE_DIRECT:
            raise ValueError('isolated=true 与 workspace="direct" 冲突')
        if self.branch.strip() and self.workspace == SUBAGENT_WORKSPACE_DIRECT:
            raise ValueError('branch 只用于沙箱，不能与 workspace="direct" 同时传')
        return self


def subagent_recursion_limit(max_iterations: int) -> int:
    """子代理 / 团队成员子图的步数上限：按轮数放宽，不限轮数时取默认大档。"""
    if max_iterations > 0:
        return max(SUBAGENT_MIN_RECURSION_LIMIT, max_iterations * SUBAGENT_RECURSION_PER_ITERATION)
    return SUBAGENT_DEFAULT_RECURSION_LIMIT


def subagent_display_title(title: str, task: str) -> str:
    """子任务卡片标题：优先用模型给的短标题，没给时退回 task 开头。

    标题会写进单行的唤醒标题（``### 名称「标题」· …``），先把换行、制表等空白压成单个空格再截断。
    """
    return (single_line(title or "") or single_line(task or ""))[:SUBAGENT_TITLE_MAX_CHARS]


def single_line(text: str) -> str:
    """所有空白（含换行、制表）压成单个空格并去掉首尾空白。"""
    return " ".join(text.split())


SUBAGENT_FOLLOWUP_SUFFIX = " · 追问"


def subagent_followup_title(previous: str, text: str) -> str:
    """追问续跑的标题：沿用原标题加「· 追问」后缀（多次追问不叠加）；没有原标题才退回追问正文开头。"""
    base = single_line(previous or "")
    while base.endswith(SUBAGENT_FOLLOWUP_SUFFIX):
        base = base[: -len(SUBAGENT_FOLLOWUP_SUFFIX)].rstrip()
    if not base:
        return subagent_display_title("", text)
    return base[: SUBAGENT_TITLE_MAX_CHARS - len(SUBAGENT_FOLLOWUP_SUFFIX)].rstrip() + SUBAGENT_FOLLOWUP_SUFFIX


def _instance_thread_id(
    parent_thread_id: str, name: str, instance_id: str, worker_id: str, *, stable: bool = False
) -> str:
    """可写子代理带 instance_id 时用稳定线程 ID（跨轮续用实例记忆），其余按本次 run 生成。"""
    if (stable or name == SUBAGENT_OPERATOR) and instance_id:
        digest = hashlib.sha256(f"{parent_thread_id}\0{name}\0{instance_id}".encode()).hexdigest()[:24]
        return f"{SUBAGENT_THREAD_PREFIX}instance-{digest}"
    return f"{SUBAGENT_THREAD_PREFIX}{worker_id}"


def _subagent_tool_description(catalog: str) -> str:
    return subagent_tool_description(catalog, MAX_SUBAGENT_RESULT_CHARS)


def _build_subagent_initial_state(
    *,
    restored_state: dict[str, Any],
    task: str,
    spec_skills: list[str] | None,
    capability: str,
    active_skills: list[str],
    max_iterations: int,
    model_config: dict[str, str],
    sub_model: str,
    sub_supports_vision: bool,
    worker_id: str,
    instance_thread_id: str,
    instance_label: str,
    parent_thread_id: str,
    project_snapshot: dict[str, Any],
    project_fingerprint: str,
    parent_metadata: dict[str, Any] | None = None,
    definition_state: dict[str, Any] | None = None,
    cache_namespace: str = "",
    effort_slots: tuple[str, ...] = SUBAGENT_SLOTS,
    thinking: SubagentThinking | None = None,
) -> dict[str, Any]:
    """子图初始 state：operator 续跑时叠在上一轮检查点之上，并注入父会话的项目规则快照。

    ``task`` 是发给模型的任务消息全文（分段时已含 head）；``definition_state`` 是与之一致的
    ``definition_seen`` / ``definition_head_values``。``cache_namespace`` 是子代理稳定的缓存会话 ID。
    ``thinking`` 是已按父轮次算好的思考设置（``delegate_thinking.subagent_thinking``）；没传时（Team 成员）
    只按 ``effort_slots`` 依次尝试的槽位取档位（设置页按槽位设的档位，见 ``app.agent.slot_effort``），思考保持开启。

    无人值守身份与权限档原样继承父轮次：子代理没有人替它点确认，若回落在场模式，第一个需要
    审批的工具就会等一张没人看的卡片。``host_background_wake`` 不继承——子代理不派生子代理。
    """
    parent = parent_metadata or {}
    resolved = thinking or SubagentThinking(reasoning_effort=slot_effort(sub_model, effort_slots))
    active_instruction_snapshots = list(
        project_snapshot.get("_active_snapshots") or ([project_snapshot] if project_snapshot else [])
    )
    active_instruction_fingerprint = str(project_snapshot.get("_active_bundle_fingerprint") or project_fingerprint)
    return {
        **restored_state,
        "messages": [*(restored_state.get("messages") or []), HumanMessage(content=task)],
        "tool_results": list(restored_state.get("tool_results") or []),
        TURN_TOOL_RESULTS_START_KEY: len(restored_state.get("tool_results") or []),
        "active_skills": (
            spec_skills if spec_skills is not None else restored_state.get("active_skills", active_skills)
        ),
        "invoked_skills": dict(restored_state.get("invoked_skills") or {}),
        "iteration": int(restored_state.get("iteration", 0)),
        "max_iterations": max_iterations,
        "model_config": {**model_config, SLOT_AGENT: sub_model},
        ENABLE_THINKING_KEY: resolved.enable_thinking,
        REASONING_EFFORT_KEY: resolved.reasoning_effort,
        "model_supports_vision": sub_supports_vision,
        "force_supervisor": False,
        "chat_mode": "agent",
        "surface": "local",
        "unattended": bool(parent.get(META_UNATTENDED, False)),
        "unattended_profile": parent.get(META_UNATTENDED_PROFILE),
        "unattended_allowed_tools": list(parent.get(META_UNATTENDED_ALLOWED_TOOLS) or []),
        "host_background_wake": False,
        "subagent_worker_id": worker_id,
        "subagent_instance_id": instance_thread_id,
        "subagent_label": instance_label,
        "subagent_capability": capability,
        "parent_thread_id": parent_thread_id,
        "project_agent_instructions": str(project_snapshot.get("content") or ""),
        "project_agent_instructions_fingerprint": project_fingerprint,
        "project_agent_instructions_source": {
            "path": str(project_snapshot.get("source_path") or ""),
            "kind": str(project_snapshot.get("source_kind") or ""),
            "byte_count": int(project_snapshot.get("byte_count") or 0),
        },
        "project_instructions_snapshot": project_snapshot,
        "project_instruction_active_snapshots": active_instruction_snapshots,
        "project_instruction_active_bundle_fingerprint": active_instruction_fingerprint,
        "project_instruction_index": list(project_snapshot.get("index") or []),
        "project_instruction_index_revision": str(project_snapshot.get("index_revision") or ""),
        "project_instruction_index_complete": bool(project_snapshot.get("index_complete", True)),
        "project_instruction_refresh_count": 0,
        **(definition_state or {}),
        **({SUBAGENT_CACHE_NAMESPACE_KEY: cache_namespace} if cache_namespace else {}),
    }
