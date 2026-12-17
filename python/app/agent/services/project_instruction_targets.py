"""Path targets of workspace tool calls and persistent shell working directories."""

from __future__ import annotations

import posixpath
import re
from dataclasses import dataclass
from typing import Any

from app.agent.state import AgentState
from app.primitives.messages import ToolMessage


@dataclass(frozen=True, slots=True)
class PathTarget:
    path: str
    is_directory: bool = False


def _path(value: object) -> str:
    return str(value or "").strip()


def _normalized_target_key(target: PathTarget) -> tuple[str, bool]:
    raw = target.path.replace("\\", "/").strip()
    if ":/" in raw:
        member, relative = raw.split(":/", 1)
        normalized = posixpath.normpath(f"/{relative}").lstrip("/")
        path = f"{member.casefold()}:/{normalized}" if normalized else f"{member.casefold()}:/"
    else:
        path = posixpath.normpath(raw or ".")
        if re.match(r"^[A-Za-z]:/", path):
            path = f"{path[0].casefold()}{path[1:]}"
    return path, target.is_directory


def _collapse_targets_by_directory_ancestor(targets: list[PathTarget]) -> list[PathTarget]:
    collapsed: list[PathTarget] = []

    def contains(directory: str, candidate: str) -> bool:
        base = directory.rstrip("/")
        return candidate == base or candidate.startswith(f"{base}/")

    for target in targets:
        if any(existing.is_directory and contains(existing.path, target.path) for existing in collapsed):
            continue
        if target.is_directory:
            collapsed = [existing for existing in collapsed if not contains(target.path, existing.path)]
        collapsed.append(target)
    return collapsed


def _tool_targets(call: dict[str, Any]) -> tuple[PathTarget, ...]:
    name = str(call.get("name") or "")
    args = call.get("args") if isinstance(call.get("args"), dict) else {}
    action = str(args.get("action") or "")

    if name == "text_file" and action == "read" and isinstance(args.get("files"), list):
        items = [item for item in args["files"] if isinstance(item, dict)]
        return tuple(PathTarget(path) for item in items if (path := _path(item.get("path"))))
    if name in {"text_file", "read", "grep", "file_create", "file_modify"}:
        path = _path(args.get("path")) or "."
        return (PathTarget(path, action == "search" or name == "grep"),)
    if name in {"terminal", "shell_execute"} and action in {"", "execute"}:
        directory = PathTarget(_path(args.get("working_directory")) or ".", True)
        script = _path(args.get("script_path"))
        return (directory, PathTarget(script)) if script else (directory,)
    if name in {"office", "pdf_read", "analyze_image", "artifact_report"}:
        path = _path(args.get("path"))
        return (PathTarget(path),) if path else ()
    if name == "analyze_images":
        paths = args.get("paths")
        if isinstance(paths, list):
            return tuple(PathTarget(_path(path)) for path in paths if _path(path))
    if name == "rule_proposal" and action == "propose":
        target_path = _path(args.get("target_path")) or "AGENTS.md"
        member_id = _path(args.get("member_id"))
        qualified = f"{member_id}:/{target_path}" if member_id else target_path
        return (PathTarget(qualified),)
    return ()


# (模式, 是否改变后续命令的 cwd)：cd 类会移动 cwd，`git -C` 只作用于当条 git 命令。
_SHELL_DIRECTORY_PATTERNS = (
    (
        re.compile(
            r"(?:^|[;&|]\s*)(?:cd|pushd|set-location)(?:\s+-(?:literal)?path)?\s+"
            r"(?:\"([^\"]+)\"|'([^']+)'|([^\s;&|]+))",
            re.IGNORECASE,
        ),
        True,
    ),
    (
        re.compile(
            r"(?:^|\s)git\s+-C\s+(?:\"([^\"]+)\"|'([^']+)'|([^\s;&|]+))",
            re.IGNORECASE,
        ),
        False,
    ),
)
# 依赖运行时展开的路径（`~`、`cd -`、`$env:X`、`%VAR%`）无法静态推断。
_RUNTIME_EXPANDED_SHELL_PATH = re.compile(r"^[~-]|[$%]")
# `D:foo` 是相对于 D 盘当前目录的路径，同样只有运行时才知道实际位置。
_DRIVE_RELATIVE_SHELL_PATH = re.compile(r"^[A-Za-z]:(?![/\\]|$)")
_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:(?:/|$)")


def _explicit_shell_moves(command: str) -> list[tuple[str, bool]]:
    """按出现顺序返回命令里的目录参数及其是否移动 cwd。"""
    moves: list[tuple[int, str, bool]] = []
    for pattern, changes_cwd in _SHELL_DIRECTORY_PATTERNS:
        for match in pattern.finditer(command):
            path = next((group for group in match.groups() if group), "")
            if path:
                moves.append((match.start(), path, changes_cwd))
    return [(path, changes_cwd) for _, path, changes_cwd in sorted(moves, key=lambda move: move[0])]


def _normalized_shell_path(path: str) -> str | None:
    """词法规范化；相对路径或成员别名路径经 `..` 越出工作区根时返回 None。

    Host 只接受工作区内的相对目标，工作区外没有项目规则可载入；绝对路径在根上夹住，
    与文件系统语义一致。真正的访问授权仍由安全网关对实际命令判定。
    """
    raw = path.replace("\\", "/").strip()
    if _DRIVE_PREFIX.match(raw):
        return f"{raw[:2]}{posixpath.normpath('/' + raw[2:].lstrip('/'))}"
    if raw.startswith("/"):
        return posixpath.normpath(raw)
    if ":/" in raw:
        alias, relative = raw.split(":/", 1)
        normalized = posixpath.normpath(relative or ".")
        if normalized == ".." or normalized.startswith("../"):
            return None
        return f"{alias}:/" if normalized == "." else f"{alias}:/{normalized}"
    normalized = posixpath.normpath(raw or ".")
    return None if normalized == ".." or normalized.startswith("../") else normalized


def _is_rooted_shell_path(path: str) -> bool:
    raw = path.replace("\\", "/")
    return raw.startswith("/") or bool(_DRIVE_PREFIX.match(raw)) or ":/" in raw


def _resolved_shell_directories(base: str, command: str) -> tuple[tuple[str, ...], str | None]:
    """沿命令里的 cd 链推算每个目录参数的实际位置。

    返回 (可交给 Host 解析的目录, 命令结束后的 cwd)。cwd 为 None 表示已无法静态推断，
    此后的相对路径不再产生目标；`..` 越出工作区的目录同样跳过，而不是让整批调用失败。
    """
    cwd: str | None = _normalized_shell_path(base or ".")
    directories: list[str] = []
    for path, changes_cwd in _explicit_shell_moves(command):
        resolved: str | None = None
        if not (_RUNTIME_EXPANDED_SHELL_PATH.search(path) or _DRIVE_RELATIVE_SHELL_PATH.match(path)):
            if _is_rooted_shell_path(path):
                resolved = _normalized_shell_path(path)
            elif cwd is not None:
                # 先拼接再规范化：越出根的 `..` 要被识别出来，而不是在根上被静默夹住。
                resolved = _normalized_shell_path(f"{cwd.rstrip('/')}/{path}")
        if resolved is not None:
            directories.append(resolved)
        if changes_cwd:
            cwd = resolved
    return tuple(directories), cwd


def _shell_scope_targets(call: dict[str, Any], state: AgentState) -> tuple[PathTarget, ...]:
    if str(call.get("name") or "") not in {"terminal", "shell_execute"}:
        return ()
    args = call.get("args") if isinstance(call.get("args"), dict) else {}
    action = str(args.get("action") or "execute")
    if action not in {"execute", "write"}:
        return ()
    command = str(args.get("command") if action == "execute" else args.get("input") or "")
    targets: list[PathTarget] = []
    base = _path(args.get("working_directory")) or "."
    if action == "write":
        shell_id = str(args.get("shell_id") or "")
        working_directories = state.get("project_instruction_shell_working_directories") or {}
        current_directory = _path(working_directories.get(shell_id)) if isinstance(working_directories, dict) else ""
        base = current_directory or "."
        normalized_current = _normalized_shell_path(current_directory) if current_directory else None
        if normalized_current is not None:
            targets.append(PathTarget(normalized_current, True))
    directories, _ = _resolved_shell_directories(base, command)
    targets.extend(PathTarget(path, True) for path in directories)
    normalized_command = command.replace("\\", "/").casefold()
    for entry in state.get("project_instruction_index") or []:
        if not isinstance(entry, dict):
            continue
        scope = str(entry.get("scope_root") or "")
        member = str(entry.get("member_name") or "")
        if scope in {"", "."}:
            continue
        relative_needle = f"{scope.strip('/')}/".casefold()
        qualified = f"{member}:/{scope.strip('/')}".casefold() if member else ""
        if relative_needle in normalized_command or (qualified and qualified in normalized_command):
            targets.append(PathTarget(f"{member}:/{scope}" if member else scope, True))
    return tuple(targets)


_PERSISTENT_SHELL_ID = re.compile(r"\bshell_id=([^\s]+)")


def update_project_instruction_shell_scopes(
    state: AgentState,
    executed: list[tuple[ToolMessage, dict[str, Any]]],
) -> dict[str, str] | None:
    scopes = dict(state.get("project_instruction_shell_working_directories") or {})
    changed = False
    for _, result in executed:
        if result.get("tool_name") not in {"terminal", "shell_execute"} or not result.get("success"):
            continue
        tool_input = result.get("tool_input") if isinstance(result.get("tool_input"), dict) else {}
        action = str(tool_input.get("action") or "execute")
        if action == "execute":
            match = _PERSISTENT_SHELL_ID.search(str(result.get("output") or ""))
            if not match:
                continue
            shell_id = match.group(1)
            working_directory = _path(tool_input.get("working_directory")) or "."
            _, final_cwd = _resolved_shell_directories(working_directory, str(tool_input.get("command") or ""))
            # cwd 无法静态推断时沿用启动目录：只影响规则作用域的选取，不影响访问授权。
            scopes[shell_id] = final_cwd or working_directory
            changed = True
        elif action == "write":
            shell_id = str(tool_input.get("shell_id") or "")
            if shell_id not in scopes:
                continue
            _, final_cwd = _resolved_shell_directories(scopes[shell_id], str(tool_input.get("input") or ""))
            if final_cwd and final_cwd != scopes[shell_id]:
                scopes[shell_id] = final_cwd
                changed = True
        elif action == "kill":
            changed = scopes.pop(str(tool_input.get("shell_id") or ""), None) is not None or changed
    return scopes if changed else None
