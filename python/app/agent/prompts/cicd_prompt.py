"""CI/CD 对话（方案 §13.2）：head 的 `cicd` 键与 system 里的固定指引。

事实由宿主按对话绑定的仓库每轮下发（`MessageRequest.cicd`），写进 head，变化才重发，
对 prompt cache 友好；固定指引只在 CI/CD 对话的 system 里出现，同一对话内不变。
宿主下发的结构见 `src-tauri/src/cicd/turn_context.rs`：`{repoRoot, facts}`，facts 里是
`cicd` 工具 status 的结果加 `recentRuns` / `latestFailure`，取数失败时为 `{error}`；另有 `secretEnv`：本对话可用的密钥变量名（只有名字）。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.tools.cicd_constants import CICD_TOOL_NAME

#: CI/CD 对话里常驻（不走延迟加载）的工具。secret_env 的名字与 `secret_env_tool.SECRET_ENV_TOOL_NAME` 一致；
#: 这里不 import 该模块，避免 prompts 加载工具实现。
SECRET_ENV_TOOL_NAME = "secret_env"
CICD_RESIDENT_TOOLS: frozenset[str] = frozenset({CICD_TOOL_NAME, SECRET_ENV_TOOL_NAME})

#: head `cicd` 键的长度上限（含日志片段）。宿主侧片段上限 4 KB，这里再兜一层。
CICD_HEAD_MAX_CHARS = 6000

CICD_GUIDE = """This is a CI/CD conversation bound to a local Git repository (see the `cicd` key in head).
- The `cicd` head key is the repository's CI/CD state, refreshed by the host every turn (reused for up to 30 seconds per repository); check it before answering. For job details, full log excerpts, workflow lists, or to run / rerun / cancel / download, use the `cicd` tool with `ci_run_id` taken from the run ids in head.
- To fix a CI failure: locate the file and line from the failure log, reproduce and fix it locally, then remind the user to commit and push; after the push you may wait for the result with `cicd` wait.
- Secrets and tokens never enter the conversation: never ask the user for them, print them or write them to files. When a command needs a secret, inject it by variable name with terminal's `secret_env` parameter (head lists the available names); for a variable not yet registered, use the `secret_env` tool's request so the user fills it in on a card.
- `GH_TOKEN` / `GITLAB_TOKEN` are the tokens of the connected code-hosting accounts: pass `secret_env=["GH_TOKEN"]` when `gh` / `glab` and similar commands need them, and the host picks the account by the repository remote. The first injection in this conversation shows a card for the user to confirm; if the user declines, do not retry. Registering or replacing these two variables is how the user connects or updates an account.
- When head shows no connected code-hosting account, point the user to Settings › Remote to connect one."""


def cicd_block(enabled: bool) -> str:
    """CI/CD 对话的 system 指引；普通对话为空串。"""
    return f"<cicd_conversation>\n{CICD_GUIDE}\n</cicd_conversation>" if enabled else ""


def resident_tools(enabled: bool) -> frozenset[str]:
    """本对话不延迟加载的工具名。"""
    return CICD_RESIDENT_TOOLS if enabled else frozenset()


def _text(value: object) -> str:
    return "" if value is None else str(value)


def _error(error: Mapping[str, Any]) -> str:
    return f"{_text(error.get('code'))}: {_text(error.get('message'))}"


def _run_line(run: Mapping[str, Any]) -> str:
    number = f"#{run['number']}" if run.get("number") else ""
    parts = [
        number,
        _text(run.get("name")),
        _text(run.get("state")),
        _text(run.get("branch")),
        _text(run.get("commit")),
    ]
    event = f"({run['event']})" if run.get("event") else ""
    return " ".join(part for part in [*parts, event, f"id={_text(run.get('id'))}"] if part)


def _project_lines(project: Mapping[str, Any]) -> list[str]:
    where = " · ".join(
        part
        for part in (
            _text(project.get("platform")),
            _text(project.get("host")),
            _text(project.get("repoPath")),
            f"remote {project['remote']}" if project.get("remote") else "",
        )
        if part
    )
    access = "can run / rerun / cancel" if project.get("canWrite") else "read-only"
    config = "local CI config present" if project.get("hasConfig") else "no local CI config"
    return [f"Platform: {where or 'unrecognized'}", f"Status: {_text(project.get('status'))} ({access}, {config})"]


def _head_line(head: Mapping[str, Any]) -> str:
    commit = _text(head.get("commit"))[:7]
    tracking = (
        f", tracking {head['upstream']}, ahead {head.get('ahead', 0)} behind {head.get('behind', 0)}"
        if head.get("upstream")
        else ", no upstream"
    )
    return f"Current: {_text(head.get('branch')) or '(detached HEAD)'} @ {commit}{tracking}"


def _runs_lines(facts: Mapping[str, Any]) -> list[str]:
    lines: list[str] = []
    head_runs = facts.get("headRuns")
    if isinstance(head_runs, Mapping):
        lines.append(f"Runs on current commit: {_text(head_runs.get('overall')) or 'none'}")
        lines.extend(f"  - {_run_line(run)}" for run in head_runs.get("runs") or [])
    elif isinstance(facts.get("headRunsError"), Mapping):
        lines.append(f"Runs on current commit: unavailable ({_error(facts['headRunsError'])})")
    if isinstance(facts.get("recentRunsError"), Mapping):
        lines.append(f"Recent runs: unavailable ({_error(facts['recentRunsError'])})")
    elif facts.get("recentRuns"):
        lines.append("Recent runs:")
        lines.extend(f"  - {_run_line(run)}" for run in facts["recentRuns"])
    return lines


def _failure_lines(failure: Mapping[str, Any]) -> list[str]:
    run = failure.get("run") or {}
    lines = [f"Latest failure: {_run_line(run)}"]
    if isinstance(failure.get("error"), Mapping):
        return [*lines, f"  Log unavailable ({_error(failure['error'])})"]
    log = failure.get("log")
    if isinstance(log, Mapping):
        step = f" · step {log['step']}" if log.get("step") else ""
        lines.append(f"  Failed job: {_text(log.get('jobName'))} id={_text(log.get('jobId'))}{step}")
        lines.append("  Log excerpt" + (" (beginning truncated)" if log.get("truncated") else "") + ":")
        lines.extend(f"    {line}" for line in _text(log.get("text")).splitlines())
    return lines


def _secret_env_line(names: object) -> str:
    listed = [str(name) for name in names] if isinstance(names, list) else []
    return f"Available secret variables: {', '.join(listed) if listed else 'none'} (inject by name with terminal's secret_env)"


def cicd_value(cicd: Mapping[str, Any] | None) -> str:
    """head `cicd` 键的取值；不是 CI/CD 对话时为空串。"""
    if not cicd:
        return ""
    lines = [f"Repository: {_text(cicd.get('repoRoot'))}"]
    if "secretEnv" in cicd:
        lines.append(_secret_env_line(cicd.get("secretEnv")))
    facts = cicd.get("facts")
    if not isinstance(facts, Mapping):
        return "\n".join(lines)
    if isinstance(facts.get("error"), Mapping):
        lines.append(
            f"CI/CD info temporarily unavailable: {_error(facts['error'])}; retry with the cicd tool's status when needed"
        )
        return "\n".join(lines)
    if isinstance(facts.get("project"), Mapping):
        lines.extend(_project_lines(facts["project"]))
    if isinstance(facts.get("head"), Mapping):
        lines.append(_head_line(facts["head"]))
    lines.extend(_runs_lines(facts))
    if isinstance(facts.get("latestFailure"), Mapping):
        lines.extend(_failure_lines(facts["latestFailure"]))
    return "\n".join(lines)[:CICD_HEAD_MAX_CHARS]
