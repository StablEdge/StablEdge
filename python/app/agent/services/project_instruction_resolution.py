"""Per-call target planning and Host resolution for the project-instruction preflight.

一个目标解析失败只拒绝引用它的调用：同批其他调用的规则作用域已经解析成功，
没有理由陪着失败。目标按目录祖先折叠后再请求 Host，所以调用与目标的归属关系
通过"被哪个折叠后目标覆盖"来追踪。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from app.agent.context.project_instructions import (
    ProjectInstructionsSnapshot,
    project_instructions_issue,
)
from app.agent.services.project_instruction_targets import (
    PathTarget,
    _collapse_targets_by_directory_ancestor,
    _normalized_target_key,
    _shell_scope_targets,
    _tool_targets,
)
from app.agent.state import AgentState

logger = logging.getLogger(__name__)

PROJECT_INSTRUCTIONS_MAX_PARALLEL = 6
# Host 解析偶发 5xx/超时类状态（E3：仅瞬时错误重试，次数与退避为具名常量）。
PROJECT_INSTRUCTIONS_RESOLVE_MAX_ATTEMPTS = 3
PROJECT_INSTRUCTIONS_RESOLVE_BACKOFF_SECONDS = (0.1, 0.3)
_TRANSIENT_RESOLVE_STATUS = frozenset({408, 429, 500, 502, 503, 504})
# Host 的 user.db 被多会话写入争用时，读请求会在传输层超时而不是返回 5xx，同样属于瞬时错误。
_TRANSIENT_RESOLVE_EXCEPTIONS: tuple[type[Exception], ...] = (httpx.TimeoutException, httpx.ConnectError)
_SHELL_TOOL_NAMES = frozenset({"terminal", "shell_execute"})
_UNBOUND_SHELL_DETAIL = (
    "持久 Shell 的可信 cwd 未绑定或已跨轮失效；当前输入未发送。请新建带 working_directory 的 persistent terminal。"
)

ProjectInstructionsLoader = Callable[..., Awaitable[ProjectInstructionsSnapshot]]


@dataclass(frozen=True, slots=True)
class TargetPlan:
    """折叠后的目标，以及每个调用（按批内下标）被哪些目标覆盖。"""

    targets: tuple[PathTarget, ...]
    coverage: tuple[frozenset[int], ...]


@dataclass(frozen=True, slots=True)
class TargetResolution:
    snapshots: dict[int, ProjectInstructionsSnapshot]
    failures: dict[int, str]


def unbound_shell_writes(calls: list[dict[str, Any]], state: AgentState) -> dict[int, str]:
    """持久 Shell 的 cwd 未绑定时无法确定规则作用域，这类 write 调用直接判为预检失败。"""
    shell_scopes = state.get("project_instruction_shell_working_directories") or {}
    if not isinstance(shell_scopes, dict):
        shell_scopes = {}
    unbound: dict[int, str] = {}
    for index, call in enumerate(calls):
        args = call.get("args") if isinstance(call.get("args"), dict) else {}
        if (
            str(call.get("name") or "") in _SHELL_TOOL_NAMES
            and str(args.get("action") or "") == "write"
            and str(args.get("shell_id") or "") not in shell_scopes
        ):
            unbound[index] = _UNBOUND_SHELL_DETAIL
    return unbound


def _covers(target: PathTarget, candidate: PathTarget) -> bool:
    if target.path == candidate.path:
        return True
    base = target.path.rstrip("/")
    return target.is_directory and candidate.path.startswith(f"{base}/")


def plan_targets(calls: list[dict[str, Any]], state: AgentState, skip: set[int]) -> TargetPlan:
    per_call: list[list[PathTarget]] = []
    ordered: list[PathTarget] = []
    seen: set[tuple[str, bool]] = set()
    for index, call in enumerate(calls):
        call_targets: list[PathTarget] = []
        if index not in skip:
            for target in (*_tool_targets(call), *_shell_scope_targets(call, state)):
                path, is_directory = _normalized_target_key(target)
                normalized = PathTarget(path, is_directory)
                call_targets.append(normalized)
                if (path, is_directory) not in seen:
                    seen.add((path, is_directory))
                    ordered.append(normalized)
        per_call.append(call_targets)
    collapsed = _collapse_targets_by_directory_ancestor(ordered)

    def covering_index(call_target: PathTarget) -> int:
        index = next((index for index, target in enumerate(collapsed) if _covers(target, call_target)), None)
        if index is None:
            # 折叠与覆盖判断按同一口径实现，正常不会走到这里；万一失配也要单独解析该目标，不能静默放行。
            collapsed.append(call_target)
            index = len(collapsed) - 1
        return index

    coverage = tuple(
        frozenset(covering_index(call_target) for call_target in call_targets) for call_targets in per_call
    )
    return TargetPlan(tuple(collapsed), coverage)


def _failure_detail(target: PathTarget, exc: Exception) -> str:
    if isinstance(exc, httpx.HTTPStatusError):
        issue = project_instructions_issue(exc)
        reason = f"{issue['reason']}: {issue['detail']}"
    else:
        reason = type(exc).__name__
    return f"Host 未能解析目标 `{target.path}` 的规则作用域（{reason}），工具未执行。"


def _is_transient(exc: Exception) -> bool:
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code if exc.response is not None else 0
        return status in _TRANSIENT_RESOLVE_STATUS
    return isinstance(exc, _TRANSIENT_RESOLVE_EXCEPTIONS)


async def _load_with_retry(
    loader: ProjectInstructionsLoader,
    thread_id: str,
    target: PathTarget,
) -> ProjectInstructionsSnapshot:
    attempt = 0
    while True:
        try:
            return await loader(
                thread_id,
                tool_path=target.path,
                target_is_directory=target.is_directory,
                strict_transport=True,
                external_baseline=True,
            )
        except (httpx.HTTPStatusError, *_TRANSIENT_RESOLVE_EXCEPTIONS) as exc:
            # 重试用尽仍然抛出：写前预检必须 fail-closed，不能因为 Host 慢就放行工具。
            if not _is_transient(exc) or attempt >= PROJECT_INSTRUCTIONS_RESOLVE_MAX_ATTEMPTS - 1:
                raise
            logger.info(
                "Project instruction resolve retrying after transient error: %s (attempt %d)",
                type(exc).__name__,
                attempt + 1,
            )
            backoff = PROJECT_INSTRUCTIONS_RESOLVE_BACKOFF_SECONDS
            await asyncio.sleep(backoff[min(attempt, len(backoff) - 1)])
            attempt += 1


async def resolve_targets(
    loader: ProjectInstructionsLoader,
    thread_id: str,
    targets: tuple[PathTarget, ...],
) -> TargetResolution:
    semaphore = asyncio.Semaphore(PROJECT_INSTRUCTIONS_MAX_PARALLEL)
    snapshots: dict[int, ProjectInstructionsSnapshot] = {}
    failures: dict[int, str] = {}

    async def resolve(index: int, target: PathTarget) -> None:
        async with semaphore:
            try:
                snapshots[index] = await _load_with_retry(loader, thread_id, target)
            except Exception as exc:
                failures[index] = _failure_detail(target, exc)
                logger.warning("Project instruction preflight resolve failed: %s", failures[index])

    await asyncio.gather(*(resolve(index, target) for index, target in enumerate(targets)))
    return TargetResolution(snapshots, failures)
