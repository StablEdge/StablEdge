"""head 的 todos、opennow、recent_edits 三个键的取值（方案 §4.1）。

文件路径只写当前项目内的相对路径，不在项目内的不写：项目根取自本轮冻结的 scope
（单项目为 ``active_workspace``，SSH 为远端根，联调组按成员写成 ``成员名:/相对路径``）。
全局对话没有项目，这两个键不出值。
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from app.agent.prompts.scope_hint import WORKSPACE_KIND_COMPOSITE, normalize_path

OPENNOW_MAX = 5
RECENT_EDITS_MAX = 3
#: todos 标记里当前项名字的长度上限（含截断时补的省略号）；Lite 与 Complex 共用。
TODOS_MARKER_NAME_MAX = 80
#: 工具回执和 Planner 的完成标记；普通清单完成后不再写进 head。
TODOS_ALL_DONE = "All done"
FOCUSED_MARK = " (focused)"
_TODO_STATUS_COMPLETED = "completed"
_TODO_STATUS_IN_PROGRESS = "in_progress"
_ELLIPSIS = "…"

_WINDOWS_ROOT = re.compile(r"^(?:[A-Za-z]:\\|\\\\)")
_DONE_MARKER_RE = re.compile(rf"<todos\((\d+)/\1\):{re.escape(TODOS_ALL_DONE)}>")


def _project_roots(scope: Mapping[str, Any]) -> list[tuple[str, str]]:
    """（前缀, 根目录）：联调组的前缀是成员名，其余为空。"""
    kind = scope.get("workspace_kind")
    if kind == "ssh":
        return [("", str(scope.get("remote_root") or ""))]
    if kind == WORKSPACE_KIND_COMPOSITE:
        return [
            (f"{member.get('name')}:/", str(member.get("path") or ""))
            for member in scope.get("workspace_members") or ()
            if isinstance(member, Mapping) and member.get("name")
        ]
    return [("", str(scope.get("active_workspace") or ""))]


def _relative_to(path: str, root: str) -> str | None:
    if not path or not root:
        return None
    windows = bool(_WINDOWS_ROOT.match(root))
    separator = "\\" if windows else "/"
    base = root if root.endswith(separator) else root + separator
    if not (path.casefold().startswith(base.casefold()) if windows else path.startswith(base)):
        return None
    relative = path[len(base) :]
    return relative.replace("\\", "/") if relative else None


def project_relative_path(path: str, scope: Mapping[str, Any]) -> str | None:
    """项目内文件的相对路径（``/`` 分隔）；项目外或无法判断时返回 ``None``。"""
    target = normalize_path(path)
    for prefix, root in _project_roots(scope):
        relative = _relative_to(target, normalize_path(root))
        if relative:
            return f"{prefix}{relative}"
    return None


def _project_paths(paths: Iterable[str], scope: Mapping[str, Any], limit: int) -> list[str]:
    result: list[str] = []
    for path in paths:
        relative = project_relative_path(path, scope)
        if relative and relative not in result:
            result.append(relative)
            if len(result) == limit:
                break
    return result


def opennow_value(open_files: Sequence[Any], scope: Mapping[str, Any]) -> str:
    """用户在应用里打开的项目文件，焦点文档排第一并标注；只写路径，最多 5 个。"""
    focused = [item.path for item in open_files if item.focused]
    others = [item.path for item in open_files if not item.focused]
    paths = _project_paths([*focused, *others], scope, OPENNOW_MAX)
    focused_paths = set(_project_paths(focused, scope, 1))
    return "\n".join(f"{path}{FOCUSED_MARK}" if path in focused_paths else path for path in paths)


def recent_edits_value(paths: Sequence[str], scope: Mapping[str, Any]) -> str:
    """当前项目最近修改的文件（新的在前），用户和 Agent 的修改都算；只写路径，最多 3 个。"""
    return "\n".join(_project_paths(paths, scope, RECENT_EDITS_MAX))


def todos_marker_name(text: str) -> str:
    """标记里的名字：先压成一行，再截到 ``TODOS_MARKER_NAME_MAX``，最后转义 ``<`` ``>``。

    先截断后转义，``&lt;`` 不会被截成半个；转义后名字里没有尖括号，既关不掉标记，也拼不出分段标签。
    """
    line = " ".join(text.split())
    if len(line) > TODOS_MARKER_NAME_MAX:
        line = f"{line[: TODOS_MARKER_NAME_MAX - 1]}{_ELLIPSIS}"
    return line.replace("<", "&lt;").replace(">", "&gt;")


def todos_marker(step: int, total: int, name: str) -> str:
    """``<todos(step/total):name>``；*name* 按 `todos_marker_name` 处理。"""
    return f"<todos({step}/{total}):{todos_marker_name(name)}>"


def todos_done_marker(total: int) -> str:
    return todos_marker(total, total, TODOS_ALL_DONE)


def is_todos_done(value: str) -> bool:
    """识别 Planner 和旧版 head 里的完成标记；普通清单是否结束按条目状态判断。"""
    return bool(_DONE_MARKER_RE.fullmatch(value))


def todos_pairs_marker(items: Sequence[tuple[str, str]]) -> str:
    """按（内容, 状态）列表写标记：step 取第一个进行中的项，没有就取第一个未完成的项（从 1 起）。

    step 是位置不是完成数，乱序完成时不一定递增。全部完成写完成标记，没有待办为空。
    """
    named = [(content, status) for content, status in items if content.strip()]
    if not named:
        return ""
    numbered = list(enumerate(named, 1))
    active = [(step, content) for step, (content, status) in numbered if status == _TODO_STATUS_IN_PROGRESS]
    pending = [(step, content) for step, (content, status) in numbered if status != _TODO_STATUS_COMPLETED]
    if not pending:
        return todos_done_marker(len(named))
    step, name = (active or pending)[0]
    return todos_marker(step, len(named), name)


LITE_TODO_REMINDER = (
    "Right after finishing each item, mark it completed with todo_write. When the task ends, update the list "
    "before replying: mark finished items completed and remove canceled or no-longer-applicable ones. "
    "Don't extend or redo work just for the list, and never mark blocked work as completed."
)


def lite_todos_head(items: Sequence[tuple[str, str]]) -> str | None:
    """普通清单：完成后不发键；显式清空仍沿用清空协议。不能凭用户写的名字判完成。"""
    marker = todos_pairs_marker(items)
    if not marker:
        return ""
    if all(status == _TODO_STATUS_COMPLETED for name, status in items if name.strip()):
        return None
    return f"{marker} {LITE_TODO_REMINDER}"


def todos_value(todos: Sequence[Any]) -> str:
    """Lite 的 todos：当前项的标记，不列全部清单。"""
    return todos_pairs_marker([(todo.content, todo.status) for todo in todos])
