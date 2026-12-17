"""Deterministic project-instruction preflight before workspace tool execution."""

from __future__ import annotations

import json
import logging
from collections.abc import Collection
from dataclasses import dataclass
from typing import Any

from app.agent.context.project_instructions import (
    ProjectInstructionsSnapshot,
    empty_project_instructions,
    load_project_instructions,
    project_instruction_bundle_fingerprint,
    project_instruction_scope_bundle,
)
from app.agent.services.project_instruction_coverage import rulesets_covered_by_active
from app.agent.services.project_instruction_delivery import REFRESHED_RULES_TAG, pending_rulesets
from app.agent.services.project_instruction_impact import (
    attach_rules_notice,
    split_affected_calls,
    sync_request_snapshot,
)
from app.agent.services.project_instruction_rejections import (
    PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED,
    PROJECT_INSTRUCTIONS_REFRESH_REQUIRED,
    failed_rejections,
    refresh_rejections,
    rejected_calls,
)
from app.agent.services.project_instruction_resolution import plan_targets, resolve_targets, unbound_shell_writes
from app.agent.services.project_instruction_targets import (
    _shell_scope_targets as _shell_scope_targets,
)
from app.agent.services.project_instruction_targets import (
    _tool_targets as _tool_targets,
)
from app.agent.services.project_instruction_targets import (
    update_project_instruction_shell_scopes as update_project_instruction_shell_scopes,
)
from app.agent.services.tool_protocol import is_office_write, is_text_file_write
from app.agent.state import AgentState
from app.primitives.config import RunnableConfig
from app.primitives.messages import BaseMessage, ToolMessage
from app.runtime.context import current_thread_id

logger = logging.getLogger(__name__)

PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY = "project_instruction_runtime"
PROJECT_INSTRUCTIONS_MAX_TARGETS = 64


@dataclass(frozen=True, slots=True)
class ProjectInstructionPreflight:
    refresh_required: bool
    rejected: list[tuple[ToolMessage, dict[str, Any]]]
    state_update: dict[str, Any]
    # (放行的读操作 call_id, 新规则全文)：受影响的调用都是读时，规则挂在这条读结果末尾。
    rules_notice: tuple[str, str] = ("", "")

    def attach_rules(
        self, messages: list[BaseMessage], model_contents: dict[str, str], skip_ids: Collection[str] = ()
    ) -> tuple[list[BaseMessage], dict[str, str], dict[str, Any]]:
        """把新规则挂到读结果上，返回 (消息, model_content, 要写回的 state 更新)。

        在预算裁剪之后挂，规则不会被截掉；随 model_content 帧落库，回放逐字一致。
        规则没能挂上（本批没有可写入的文本结果）时不切换生效作用域，下一次预检仍按未送达处理。
        *skip_ids*（要原样透传的 Skill 结果，Q279）不挂，改挂同批其他结果。
        """
        if not self.rules_notice[1]:
            return messages, model_contents, self.state_update
        attached, contents = attach_rules_notice(messages, model_contents, *self.rules_notice, skip_ids=skip_ids)
        if attached is messages:
            return attached, contents, {}
        sync_request_snapshot(self.state_update)
        return attached, contents, self.state_update


_RUNTIME_STATE_KEYS = (
    "project_agent_instructions",
    "project_agent_instructions_fingerprint",
    "project_instruction_active_snapshots",
    "project_instruction_active_bundle_fingerprint",
    "project_instruction_delivered_rulesets",
    "project_instruction_index",
    "project_instruction_index_revision",
    "project_instruction_index_complete",
    "project_instruction_refresh_count",
    "project_instruction_shell_working_directories",
)


def project_instruction_runtime_metadata(state: AgentState) -> dict[str, Any]:
    return {key: state.get(key) for key in _RUNTIME_STATE_KEYS if key in state}


def project_instruction_child_snapshot(
    metadata: dict[str, Any],
    fallback: dict[str, Any] | None,
) -> dict[str, Any]:
    snapshot = dict(fallback or {})
    runtime = metadata.get(PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY)
    if not isinstance(runtime, dict):
        return snapshot
    snapshot.update(
        {
            "content": str(runtime.get("project_agent_instructions") or ""),
            "fingerprint": str(runtime.get("project_agent_instructions_fingerprint") or ""),
            "index": list(runtime.get("project_instruction_index") or []),
            "index_revision": str(runtime.get("project_instruction_index_revision") or ""),
            "index_complete": bool(runtime.get("project_instruction_index_complete", True)),
            "_active_snapshots": list(runtime.get("project_instruction_active_snapshots") or []),
            "_active_bundle_fingerprint": str(runtime.get("project_instruction_active_bundle_fingerprint") or ""),
        }
    )
    return snapshot


def _scope_state_update(
    state: AgentState,
    snapshots: list[ProjectInstructionsSnapshot],
    indexed: ProjectInstructionsSnapshot,
    *,
    sync_request: bool = True,
) -> dict[str, Any]:
    bundle_fingerprint = project_instruction_bundle_fingerprint(snapshots)
    bundle_content = project_instruction_scope_bundle(snapshots)
    state_update = {
        "project_agent_instructions": bundle_content,
        "project_agent_instructions_fingerprint": bundle_fingerprint,
        "project_agent_instructions_source": {
            "kind": "target_scoped_bundle",
            "targets": [
                {
                    "member_id": snapshot["member_id"],
                    "target_path": snapshot["target_path"],
                    "ruleset_fingerprint": snapshot["ruleset_fingerprint"],
                }
                for snapshot in snapshots
            ],
        },
        "project_instruction_active_snapshots": [_wire_snapshot(snapshot) for snapshot in snapshots],
        "project_instruction_active_bundle_fingerprint": bundle_fingerprint,
        "project_instruction_index": [dict(entry) for entry in indexed["index"]],
        "project_instruction_index_revision": indexed["index_revision"],
        "project_instruction_index_complete": indexed["index_complete"],
        "project_instruction_refresh_count": int(state.get("project_instruction_refresh_count") or 0) + 1,
    }
    if sync_request:
        sync_request_snapshot(state_update)
    return state_update


async def refresh_project_instructions_after_proposal(
    state: AgentState,
    executed: list[tuple[ToolMessage, dict[str, Any]]],
    config: RunnableConfig,
) -> dict[str, Any]:
    applied: dict[str, Any] | None = None
    for _, result in executed:
        if result.get("tool_name") != "rule_proposal" or not result.get("success"):
            continue
        output = result.get("output")
        try:
            payload = json.loads(output) if isinstance(output, str) else output
        except (TypeError, json.JSONDecodeError):
            continue
        if isinstance(payload, dict) and payload.get("status") in {"applied", "reverted"}:
            applied = payload
    if applied is None:
        return {}
    metadata = (config or {}).get("metadata") or {}
    thread_id = str(metadata.get("parent_thread_id") or current_thread_id.get() or "")
    member_id = str(applied.get("member_id") or "")
    target_path = str(applied.get("target_path") or "")
    if not thread_id or not member_id or not target_path:
        return {}
    refreshed = await load_project_instructions(
        thread_id,
        member_id=member_id,
        target_path=target_path,
        strict_transport=True,
        include_index=True,
    )
    return _scope_state_update(state, [refreshed], refreshed)


def _requires_revision_recheck(tool_name: str, tool_input: dict[str, Any]) -> bool:
    return (
        is_text_file_write(tool_name, tool_input)
        or is_office_write(tool_name, tool_input)
        or (tool_name in {"terminal", "shell_execute"} and tool_input.get("action", "execute") == "execute")
    )


async def revalidate_project_instruction_mutation(
    tool_call: dict[str, Any],
    metadata: dict[str, Any],
    config: RunnableConfig,
) -> str | None:
    runtime_state = metadata.get(PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY)
    tool_input = tool_call.get("args") if isinstance(tool_call.get("args"), dict) else {}
    if not isinstance(runtime_state, dict) or not _requires_revision_recheck(
        str(tool_call.get("name") or ""),
        tool_input,
    ):
        return None
    result = await preflight_project_instructions([tool_call], runtime_state, config)
    if not result.rejected:
        return None
    detail = str(result.rejected[0][0].content)
    if result.refresh_required:
        return (
            f"{PROJECT_INSTRUCTIONS_REFRESH_REQUIRED}: 规则在审批或执行窗口内发生变化，"
            f"新规则全文见下方 <{REFRESHED_RULES_TAG}>，当前写操作未执行。"
            f"无需另行读取 AGENTS.md；请遵守新规则后使用原参数重新调用；"
            f"系统不会自动重放写操作。retryable=true\n{detail}"
        )
    return detail


def _stale_index_snapshot(state: AgentState) -> ProjectInstructionsSnapshot:
    snapshot = empty_project_instructions()
    snapshot["index"] = tuple(state.get("project_instruction_index") or ())
    snapshot["index_revision"] = str(state.get("project_instruction_index_revision") or "")
    snapshot["index_complete"] = False
    return snapshot


def _wire_snapshot(snapshot: ProjectInstructionsSnapshot) -> dict[str, Any]:
    return {
        **snapshot,
        "entries": [dict(entry) for entry in snapshot["entries"]],
    }


async def preflight_project_instructions(
    calls: list[dict[str, Any]],
    state: AgentState,
    config: RunnableConfig | None = None,
) -> ProjectInstructionPreflight:
    if "project_instruction_active_bundle_fingerprint" not in state:
        return ProjectInstructionPreflight(False, [], {})
    # 失败按调用归属：只拒绝自身目标无法解析的调用，同批其余调用照常预检。
    failed = unbound_shell_writes(calls, state)
    plan = plan_targets(calls, state, skip=set(failed))
    targets = plan.targets
    if not targets:
        return ProjectInstructionPreflight(False, failed_rejections(calls, failed), {})
    if len(targets) > PROJECT_INSTRUCTIONS_MAX_TARGETS:
        return ProjectInstructionPreflight(
            False,
            rejected_calls(
                calls,
                code=PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED,
                detail=f"目标数量超过宿主上限 {PROJECT_INSTRUCTIONS_MAX_TARGETS}，工具未执行。",
            ),
            {},
        )

    metadata = (config or {}).get("metadata") or {}
    thread_id = str(metadata.get("parent_thread_id") or current_thread_id.get() or "")
    if not thread_id:
        return ProjectInstructionPreflight(
            False,
            rejected_calls(
                calls,
                code=PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED,
                detail="缺少可信 thread_id，工具未执行。",
            ),
            {},
        )

    resolution = await resolve_targets(load_project_instructions, thread_id, targets)
    for index, covering in enumerate(plan.coverage):
        failure = next(
            (resolution.failures[target] for target in sorted(covering) if target in resolution.failures), None
        )
        if failure is not None:
            failed.setdefault(index, failure)
    failed_results = failed_rejections(calls, failed)
    relevant = sorted(
        {target for index, covering in enumerate(plan.coverage) if index not in failed for target in covering}
    )
    if not relevant:
        return ProjectInstructionPreflight(False, failed_results, {})

    unique: dict[str, ProjectInstructionsSnapshot] = {}
    for target in relevant:
        snapshot = resolution.snapshots[target]
        unique.setdefault(snapshot["ruleset_fingerprint"], snapshot)
    snapshots = sorted(
        unique.values(),
        key=lambda item: (item["member_id"], item["target_path"], item["ruleset_fingerprint"]),
    )
    provisional_fingerprint = project_instruction_bundle_fingerprint(snapshots)
    active_fingerprint = str(state.get("project_instruction_active_bundle_fingerprint") or "")
    if provisional_fingerprint == active_fingerprint:
        return ProjectInstructionPreflight(False, failed_results, {})

    # 目标规则条目被当前生效条目完全覆盖（含空集）时放行且不改写生效作用域；
    # 出现未生效的规则文件或同路径内容已更新时仍须刷新，判定见 project_instruction_coverage。
    if rulesets_covered_by_active(snapshots, state.get("project_instruction_active_snapshots") or []):
        return ProjectInstructionPreflight(False, failed_results, {})
    pending, delivered_update = pending_rulesets(snapshots, state)
    if not pending:
        return ProjectInstructionPreflight(False, failed_results, delivered_update)

    # 只拦受新规则管辖目录里的写和命令；读照常执行，规则随第一条受影响的读结果送达（#22）。
    active = state.get("project_instruction_active_snapshots") or []
    blocked, readers = split_affected_calls(calls, plan.coverage, resolution.snapshots, pending, active, set(failed))
    rules = project_instruction_scope_bundle(pending)
    index_target = targets[relevant[0]]
    try:
        indexed = await load_project_instructions(
            thread_id,
            tool_path=index_target.path,
            target_is_directory=index_target.is_directory,
            strict_transport=True,
            external_baseline=True,
            include_index=True,
        )
    except Exception as exc:
        # 目标作用域规则已由 Host 解析成功；索引只是全工作区规则目录，失败时沿用旧索引并标记不完整，
        # 否则远端大目录下每次调用都会因同一个超时被拒，且永远无法收敛到新指纹。
        logger.warning(
            "Project instruction index refresh failed (%s); keeping previous index as incomplete",
            type(exc).__name__,
        )
        indexed = _stale_index_snapshot(state)
    # 只有读受影响时规则未必挂得上：请求级快照等 attach_rules 挂上了再切。
    state_update = _scope_state_update(state, snapshots, indexed, sync_request=bool(blocked))
    if not blocked:
        # 只有读受影响：照常执行并切换生效作用域，与「拦下后带规则重调」等价，只是省掉一次重调。
        notice = (str(readers[0].get("id") or ""), rules)
        return ProjectInstructionPreflight(False, failed_results, state_update, notice)
    return ProjectInstructionPreflight(True, refresh_rejections(calls, blocked, failed_results, rules), state_update)
