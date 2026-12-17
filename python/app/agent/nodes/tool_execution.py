"""Tool-call gating, partitioning, and invocation."""

from __future__ import annotations

import asyncio
import logging
import os
import tempfile
from pathlib import Path
from time import perf_counter
from typing import Any

from app.agent.constants import TOOL_RESULT_INVOKED_KEY, tool_error_message
from app.agent.nodes.tool_bus import invoke_tool_on_bus
from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.empty_args_guard import MISSING_FIELDS_KEY, incomplete_tool_args
from app.agent.services.host_capability_policy import HOST_CAPABILITY_UNAVAILABLE, host_capability_block
from app.agent.services.invalid_tool_args import invalid_tool_args, reject_invalid_tool_args
from app.agent.services.mcp_adapter import mcp_dynamic_tool
from app.agent.services.mode_policy import (
    PARALLEL_SAFE_TOOLS,
    TASK_BUILDER_ONLY_TOOLS,
    chat_mode_blocked_message,
    is_tool_allowed,
    task_builder_blocked_message,
)
from app.agent.services.plugin_redaction import model_tool_output
from app.agent.services.project_instruction_delivery import escape_rule_tags
from app.agent.services.project_instruction_preflight import revalidate_project_instruction_mutation
from app.agent.services.repaired_arguments import mark_repaired_calls, with_call_notices
from app.agent.services.repeat_failure_guard import reject_repeated_argument_failures
from app.agent.services.skill_execution_adapters import (
    SKILL_EXECUTION_CONTEXT_METADATA_KEY,
    get_skill_execution_adapter,
)
from app.agent.services.tool_protocol import is_parallel_safe_tool_call
from app.agent.services.unattended_policy import (
    decide_approval_from_metadata,
    is_unattended_metadata,
    unattended_blocked_message,
)
from app.agent.services.wire_calls import call_run_metadata
from app.agent.skill_identity import is_skill_load
from app.agent.team.policy import team_tool_block
from app.agent.team_hooks import colleague_tool_block
from app.agent.tool_errors import (
    TOOL_ARGUMENTS_EMPTY,
    TOOL_ARGUMENTS_INVALID,
    empty_arguments_message,
    is_argument_error,
)
from app.issues_gate.exec_cap import exec_cap_block
from app.issues_gate.policy import indirect_exec_block
from app.primitives.config import RunnableConfig
from app.primitives.messages import ToolMessage
from app.primitives.tools import BaseTool
from app.runtime.context import current_tool_call_id
from app.tools.delegate_constants import SUBAGENT_ACTION_RUN, SUBAGENT_SPAWN_ACTIONS, SUBAGENT_TOOL_NAME
from app.tools.delegate_limits import subagent_concurrency
from app.tools.harness_tool import HARNESS_COMPLETE_TOOL_NAME
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME

logger = logging.getLogger(__name__)
_CONTENT_CACHE_THRESHOLD = 1024
MAX_PARALLEL_TOOL_CALLS = 4
#: 子代理调用用自己的信号量：``wait=true`` 的同步子代理会长时间占着名额，不能挤掉普通工具。
#: 上限取设置页「子代理并发上限」（``delegate_limits.subagent_concurrency``），每次执行时读。


def _cache_large_content(tool_name: str, tool_input: dict) -> str | None:
    content = tool_input.get("content") or tool_input.get("code") or ""
    if not isinstance(content, str) or len(content) < _CONTENT_CACHE_THRESHOLD:
        return None
    try:
        suffix = {
            "file_create": ".txt",
            "text_file": ".txt",
            "shell_execute": ".sh",
            "terminal": ".sh",
        }.get(tool_name, ".txt")
        if tool_input.get("path"):
            suffix = Path(tool_input["path"]).suffix or suffix
        fd, tmp_path = tempfile.mkstemp(suffix=suffix, prefix="agent_cache_")
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(content)
        return tmp_path
    except Exception:
        logger.debug("Failed to cache content for %s", tool_name, exc_info=True)
        return None


def partition_tool_calls(
    calls: list[dict[str, Any]],
) -> list[tuple[bool, list[dict[str, Any]]]]:
    """Group adjacent calls by whether concurrent execution is safe."""
    groups: list[tuple[bool, list[dict[str, Any]]]] = []
    for call in calls:
        args = call.get("args") if isinstance(call.get("args"), dict) else {}
        parallel = call.get("name", "") in PARALLEL_SAFE_TOOLS or is_parallel_safe_tool_call(
            str(call.get("name") or ""), args
        )
        if call.get("name") == SUBAGENT_TOOL_NAME:
            # 所有 run 都并行：沙箱里的 operator 各写各的分支；直接写主工作区的 operator
            # 由 delegate_worktree.claim_direct 保证同一对话只有一个，多的返回 direct_busy。
            parallel = args.get("action", SUBAGENT_ACTION_RUN) == SUBAGENT_ACTION_RUN
        if groups and groups[-1][0] == parallel:
            groups[-1][1].append(call)
        else:
            groups.append((parallel, [call]))
    return groups


def gate_tool_calls(
    calls: list[dict[str, Any]],
    max_subagent: int | None = None,
    previous_results: list[dict[str, Any]] | None = None,
    source_message: Any = None,
) -> tuple[list[dict[str, Any]], list[tuple[ToolMessage, dict[str, Any]]]]:
    """Reject subagent calls beyond the per-turn budget and exact repeats of argument errors.

    只有会跑起子代理的调用（run / message）占名额；分支动作、list、steer 等不占。
    ``source_message`` 是发出这批调用的 AIMessage：流式收尾时登记为参数不合法的调用先拦下、不占名额。
    """
    max_subagent = max_subagent if max_subagent is not None else subagent_concurrency()
    count = 0
    allowed: list[dict[str, Any]] = []
    calls, rejected = reject_invalid_tool_args(
        mark_repaired_calls(calls, source_message), invalid_tool_args(source_message)
    )
    for call in calls:
        args = call.get("args") if isinstance(call.get("args"), dict) else {}
        if (
            str(call.get("name", "")) == SUBAGENT_TOOL_NAME
            and args.get("action", SUBAGENT_ACTION_RUN) in SUBAGENT_SPAWN_ACTIONS
        ):
            count += 1
            if count > max_subagent:
                call_id = str(call.get("id", "") or "")
                message = ToolMessage(
                    content=(
                        f"Error: 每轮最多 {max_subagent} 个子代理调用，"
                        "多余的已被拒绝。请用主 agent 直接调用专用工具完成任务。"
                    ),
                    tool_call_id=call_id,
                )
                rejected.append(
                    (
                        message,
                        {
                            "tool_call_id": call_id,
                            "tool_name": SUBAGENT_TOOL_NAME,
                            "tool_input": call.get("args", {}),
                            "output": message.content,
                            "success": False,
                            "duration_ms": 0,
                        },
                    )
                )
                continue
        allowed.append(call)
    if count > max_subagent:
        logger.warning(
            "Rejected %d excess subagent calls (limit %d per turn)",
            count - max_subagent,
            max_subagent,
        )
    allowed, repeated = reject_repeated_argument_failures(allowed, previous_results or [])
    return allowed, rejected + repeated


async def _run_one_inner(
    tool_call: dict[str, Any],
    tool_map: dict[str, BaseTool],
    semaphore: asyncio.Semaphore,
    config: RunnableConfig,
) -> tuple[ToolMessage, dict[str, Any]]:
    tool_name = str(tool_call.get("name", "") or "")
    tool_call_id = str(tool_call.get("id", "") or "")
    tool_input = tool_call.get("args", {}) or {}
    started_at = perf_counter()
    invoked = False
    error_code = ""
    missing: tuple[str, ...] = ()
    async with semaphore:
        tool = tool_map.get(tool_name) or mcp_dynamic_tool(tool_name, tool_map)
        success = True
        tool_config = dict(config)
        metadata = dict(tool_config.get("metadata", {}) or {})
        adapter_skill_name = str(tool_input.get("skill_name") or "") if is_skill_load(tool_name, tool_input) else ""
        if not (adapter_skill_name and get_skill_execution_adapter(adapter_skill_name) is not None):
            metadata.pop(SKILL_EXECUTION_CONTEXT_METADATA_KEY, None)
        if tool_call_id:
            metadata["tool_call_id"] = tool_call_id
        metadata.update(call_run_metadata(tool_call))
        tool_config["metadata"] = metadata

        if tool is None:
            output: Any = f"Error: unknown tool '{tool_name}'"
            success = False
        elif tool_name == HARNESS_COMPLETE_TOOL_NAME and not metadata.get("harness"):
            output = "Error: complete_current_todo is only available in Agent Complex."
            success = False
        elif team_block := team_tool_block(tool_name, tool_input if isinstance(tool_input, dict) else {}, metadata):
            output, success = team_block, False
        elif colleague_block := colleague_tool_block(
            tool_name, tool_input if isinstance(tool_input, dict) else {}, metadata
        ):
            output = colleague_block
            success = False
        elif host_block := host_capability_block(tool_name, tool_input, metadata):
            output, error_code, success = host_block, HOST_CAPABILITY_UNAVAILABLE, False  # 宿主实时能力做不到
        elif not is_tool_allowed(
            tool_name,
            metadata.get("chat_mode"),
            tool_input=tool_input if isinstance(tool_input, dict) else {},
            task_builder=bool(metadata.get("task_builder")),
            task_builder_multi_task=bool(metadata.get("task_builder_multi_task")),
            plugin_studio_enabled=bool(metadata.get("plugin_studio_enabled")),
        ):
            output = (
                task_builder_blocked_message(tool_name)
                if metadata.get("task_builder") or tool_name in TASK_BUILDER_ONLY_TOOLS
                else chat_mode_blocked_message(tool_name)
            )
            success = False
        elif (
            tool_name == PLUGIN_WORKER_TOOL_NAME
            and metadata.get("skill_allowed_tools")
            and tool_name not in metadata["skill_allowed_tools"]
        ):
            output = (
                "Error: 当前已加载的插件 Skill 未授权 plugin_worker；"
                "请严格使用 Skill 声明的 plugin_workspace 动作，不要猜测 Worker ID 或方法。"
            )
            success = False
        elif cap_block := await exec_cap_block(tool_name, tool_input):
            output, success = cap_block, False  # 外部任务会话的执行封顶（Q315，宿主判定，问不到即拒）
        elif indirect_block := await indirect_exec_block(tool_name, tool_input):
            output, success = indirect_block, False  # 受任务约束的会话不能借工具间接执行（宿主 issues gate 判定）
        elif is_unattended_metadata(metadata) and not decide_approval_from_metadata(
            metadata,
            tool_name,
            tool_input if isinstance(tool_input, dict) else {},
        ):
            output = unattended_blocked_message(tool_name, tool_input, metadata)
            success = False
        elif missing := incomplete_tool_args(tool_name, tool_input, tool):
            # 空参数 / 缺必需字段：不弹确认、不执行；提示升级与同一轮止损见 empty_args_guard。
            output, error_code = empty_arguments_message(tool_name, missing=missing), TOOL_ARGUMENTS_EMPTY
            success = False
        else:
            confirmation = await confirm_before_run(
                tool_name,
                tool_input,
                tool_call_id,
                metadata,
                tool_config,
            )
            if confirmation.blocked_message:
                output = confirmation.blocked_message
                success = False
                tool = None
            elif attestations := confirmation.attestation_metadata():
                execution_metadata = {**dict(tool_config.get("metadata", {}) or {}), **attestations}
                tool_config = {**tool_config, "metadata": execution_metadata}
            if tool is not None:
                revision_error = await revalidate_project_instruction_mutation(
                    tool_call,
                    dict(tool_config.get("metadata", {}) or {}),
                    tool_config,
                )
                if revision_error:
                    output = revision_error
                    success = False
                    tool = None
            if tool is not None:
                invoked = True
                try:
                    output = await invoke_tool_on_bus(tool, tool_input, tool_config, tool_call_id)
                except Exception as error:
                    output = tool_error_message(tool_name, error)
                    success = False
                    error_code = TOOL_ARGUMENTS_INVALID if is_argument_error(error, tool, tool_input) else ""

    output_text = model_tool_output(tool_name, output)
    if invoked:
        # 与事件流（stream_routes / delegate_stream）同一处理，回放逐字一致；被拦下的调用是系统写的，不转义。
        output_text = escape_rule_tags(output_text)
        if success:
            output_text = with_call_notices(output_text, metadata, tool_name, tool_input)
    if not success and output_text.startswith("Error") and not metadata.get("task_builder"):
        cached_path = _cache_large_content(tool_name, tool_input)
        if cached_path:
            output_text += (
                f"\n\n[已缓存] 本次调用的内容已保存至 {cached_path}，"
                "可使用 terminal(action='execute') 将其复制到目标路径，无需重新生成。"
            )
    result = {
        "tool_call_id": tool_call_id,
        "tool_name": tool_name,
        "tool_input": tool_input if isinstance(tool_input, dict) else {"input": tool_input},
        "output": output_text,
        "success": success,
        "duration_ms": int((perf_counter() - started_at) * 1000),
        TOOL_RESULT_INVOKED_KEY: invoked,
        **({"error_code": error_code} if error_code else {}),
        **({MISSING_FIELDS_KEY: list(missing)} if missing else {}),
    }
    return ToolMessage(content=output_text, tool_call_id=tool_call_id), result


async def _run_one(
    tool_call: dict[str, Any],
    tool_map: dict[str, BaseTool],
    semaphore: asyncio.Semaphore,
    config: RunnableConfig,
) -> tuple[ToolMessage, dict[str, Any]]:
    """Run one tool with task-local call identity and guaranteed cleanup."""
    token = current_tool_call_id.set(str(tool_call.get("id", "") or "") or None)
    try:
        return await _run_one_inner(tool_call, tool_map, semaphore, config)
    finally:
        current_tool_call_id.reset(token)


async def execute_partitioned(
    groups: list[tuple[bool, list[dict[str, Any]]]],
    tool_map: dict[str, BaseTool],
    semaphore: asyncio.Semaphore,
    config: RunnableConfig,
    subagent_semaphore: asyncio.Semaphore | None = None,
) -> list[tuple[ToolMessage, dict[str, Any]]]:
    """Execute concurrent-safe groups in parallel and mutations serially.

    Subagent calls take ``subagent_semaphore`` instead of the shared tool budget.
    """
    subagent_semaphore = subagent_semaphore or asyncio.Semaphore(subagent_concurrency())

    def gate(call: dict[str, Any]) -> asyncio.Semaphore:
        return subagent_semaphore if call.get("name") == SUBAGENT_TOOL_NAME else semaphore

    results: list[tuple[ToolMessage, dict[str, Any]]] = []
    for parallel, calls in groups:
        if parallel:
            results.extend(await asyncio.gather(*[_run_one(call, tool_map, gate(call), config) for call in calls]))
        else:
            for call in calls:
                results.append(await _run_one(call, tool_map, gate(call), config))
    return results
