"""Access scope hint — fetches current scope from Rust security gateway.

Provides a shared cache so that scope_hint and runtime_hint can reuse the
same data within a short window (avoids repeated HTTP calls per agent
iteration).

per-thread scope（硬前置 D6）：scope 随对话绑定的 workspace 变化（单项目 /
多项目联调组 / 全局），缓存必须按 thread 维度隔离——旧实现的全局单条缓存
会让并行对话互相读到对方的 default_cwd。
"""

from __future__ import annotations

import contextvars
import json
import posixpath
import re
import time
from hashlib import sha256

_SCOPE_TTL = 10  # seconds
#: 缓存条目上限：超过即整体清空（对话数有限，简单防无界增长）。
_SCOPE_CACHE_MAX_ENTRIES = 256
#: 无 thread 上下文时的缓存 key。
_GLOBAL_CACHE_KEY = ""

#: key = thread_id（无 thread 上下文时为 _GLOBAL_CACHE_KEY）。
_scope_cache: dict[str, tuple[float, dict]] = {}

# 请求开始时冻结；None 表示当前不在 Agent 请求生命周期内。
current_scope_snapshot: contextvars.ContextVar[dict | None] = contextvars.ContextVar(
    "current_scope_snapshot",
    default=None,
)

#: 联调组 workspace_kind 取值（宿主 scope 响应契约）。
WORKSPACE_KIND_COMPOSITE = "composite"

#: 成员 path_style → 提示文案。
_PATH_STYLE_LABEL = {"backslash": "paths use \\", "slash": "paths use /"}
#: 成员 os → 展示名。
_OS_LABEL = {"windows": "Windows", "macos": "macOS", "linux": "Linux"}
#: 成员 shell → 展示名。
_SHELL_LABEL = {"powershell": "PowerShell", "bash": "bash"}

_SCOPE_FIELDS = (
    "scope",
    "workspace_kind",
    "workspace_name",
    "default_cwd",
    "remote_root",
    "workspace_paths",
    "allowed_paths",
    "workspace_members",
    "default_shell",
    "remote_os",
    "active_workspace",
    "worktree",
)
#: 只供 head 的路径相对化使用、不写进 scope 提示的字段；不计入指纹，免得它推进 cache_epoch。
_UNFINGERPRINTED_FIELDS = ("active_workspace",)
#: 对话所在的会话级工作树（Host 的 `worktree` 字段；不在工作树里时没有）。
#: Host 侧 `routes/scope.rs` 的 `SIDECAR_WORKTREE_FIELDS` 测试锁定同一组字段，改名两端同步。
_WORKTREE_FIELDS = ("branch", "base", "origin_root", "project_root")
_WORKTREE_PATH_FIELDS = ("origin_root", "project_root")
#: 提示里分叉起点提交只写前几位。
_WORKTREE_BASE_PREVIEW_CHARS = 8
_MEMBER_FIELDS = (
    "name",
    "path",
    "kind",
    "os",
    "path_style",
    "shell",
    "role_description",
)


def _current_thread_id() -> str:
    try:
        from app.runtime.context import current_thread_id

        return current_thread_id.get() or _GLOBAL_CACHE_KEY
    except Exception:
        return _GLOBAL_CACHE_KEY


def normalize_path(value: object) -> str:
    path = str(value or "").strip()
    if not path:
        return ""
    if path.startswith("\\\\?\\UNC\\"):
        path = "\\\\" + path[8:]
    elif path.startswith("\\\\?\\"):
        path = path[4:]
    if re.match(r"^[A-Za-z]:[\\/]", path):
        drive = path[:2]
        rest = re.sub(r"[\\/]+", r"\\", path[2:]).rstrip("\\")
        return drive + (rest or "\\")
    if path.startswith("/"):
        return posixpath.normpath(path)
    return path.rstrip("/\\")


def normalize_scope(info: dict) -> dict:
    """只规范化业务字段，避免 Host 瞬态扩展字段击穿缓存。"""
    if not info:
        return {}
    normalized = {key: info[key] for key in _SCOPE_FIELDS if key in info}
    for key in ("default_cwd", "remote_root", "active_workspace"):
        if key in normalized:
            normalized[key] = normalize_path(normalized.get(key))
    for key in ("workspace_paths", "allowed_paths"):
        if key in normalized:
            normalized[key] = sorted(
                {normalize_path(path) for path in normalized.get(key, []) if normalize_path(path)},
                key=str.casefold,
            )

    worktree = normalized.pop("worktree", None)
    if isinstance(worktree, dict) and worktree.get("branch"):
        normalized["worktree"] = {key: str(worktree.get(key) or "").strip() for key in _WORKTREE_FIELDS}
        for key in _WORKTREE_PATH_FIELDS:
            normalized["worktree"][key] = normalize_path(normalized["worktree"][key])

    members: list[dict] = []
    for raw in normalized.get("workspace_members", []) or []:
        if not isinstance(raw, dict):
            continue
        member = {key: raw[key] for key in _MEMBER_FIELDS if key in raw}
        member["path"] = normalize_path(member.get("path"))
        for key in _MEMBER_FIELDS:
            if key == "path":
                continue
            member[key] = str(member.get(key) or "").strip()
        members.append(member)
    if "workspace_members" in normalized:
        normalized["workspace_members"] = sorted(
            members,
            key=lambda member: (
                member.get("name", "").casefold(),
                member.get("path", "").casefold(),
                member.get("kind", ""),
            ),
        )
    return normalized


def scope_fingerprint(info: dict) -> str:
    fingerprinted = {key: value for key, value in info.items() if key not in _UNFINGERPRINTED_FIELDS}
    canonical = json.dumps(fingerprinted, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    return f"sha256:{sha256(canonical.encode('utf-8')).hexdigest()}"


async def create_scope_snapshot(previous_fingerprint: str = "") -> tuple[dict, str, bool]:
    """请求开始时取得并冻结 scope；返回 snapshot、fingerprint、是否真变化。

    轮初不走 TTL 缓存：刚结束工作树、刚改访问范围后的第一条消息就要告诉模型新的范围。
    """
    snapshot = dict(await _get_cached_scope(ignore_snapshot=True, fresh=True))
    # 冷启动取不到范围时沿用上次指纹：空值不是「范围变了」，不该推进 cache_epoch。
    fingerprint = scope_fingerprint(snapshot) if snapshot or not previous_fingerprint else previous_fingerprint
    changed = bool(previous_fingerprint and previous_fingerprint != fingerprint)
    return snapshot, fingerprint, changed


async def get_cached_scope() -> dict:
    """Return scope info with short-lived TTL cache (per-thread key)."""
    snapshot = current_scope_snapshot.get()
    if snapshot is not None:
        return snapshot
    return await _get_cached_scope()


async def _get_cached_scope(*, ignore_snapshot: bool = False, fresh: bool = False) -> dict:
    if not ignore_snapshot:
        snapshot = current_scope_snapshot.get()
        if snapshot is not None:
            return snapshot
    thread_id = _current_thread_id()
    now = time.monotonic()
    cached = _scope_cache.get(thread_id)
    if cached is not None and not fresh:
        ts, data = cached
        if now - ts < _SCOPE_TTL:
            return data

    info = normalize_scope(await _fetch_scope(thread_id or None))
    if not info:
        # 取不到时沿用上次的值，不把"访问范围已清空"误报给模型；冷启动没有旧值时返回空，
        # 也不缓存空值，下一次还会再取。
        return cached[1] if cached is not None else {}
    if len(_scope_cache) >= _SCOPE_CACHE_MAX_ENTRIES:
        _scope_cache.clear()
    _scope_cache[thread_id] = (now, info)
    return info


async def _fetch_scope(thread_id: str | None) -> dict:
    try:
        from app.config import config as _cfg
        from app.security_proxy import RustSecurityProxy

        proxy = RustSecurityProxy(_cfg.rust_security_url)
        return await proxy.get_access_scope(thread_id=thread_id)
    except Exception:
        return {}


def _composite_hint(info: dict) -> str:
    """多项目联调工作区提示：按顺序列出平级成员及其环境与职责。"""
    members = info.get("workspace_members", [])
    name = info.get("workspace_name") or "Untitled"
    lines: list[str] = [f'\n\n[Multi-project workspace "{name}", {len(members)} members:']
    for member in members:
        title = member.get("name", "")
        os_label = _OS_LABEL.get(member.get("os", ""), member.get("os", ""))
        if member.get("kind") == "ssh":
            os_label += "(SSH)"
        shell_label = _SHELL_LABEL.get(member.get("shell", ""), member.get("shell", ""))
        style_label = _PATH_STYLE_LABEL.get(member.get("path_style", ""), "")
        lines.append(f"- {title}: {member.get('path', '')} · {os_label} · {shell_label} · {style_label}")
        role = (member.get("role_description") or "").strip()
        if role:
            lines.append(f"  Role: {role}")
    lines.append(
        "Members are equal peers, listed in the order above. "
        "To avoid ambiguity, access files as `member:/relative/path` or as an absolute path inside a member root. "
        "When operating on any member (especially an SSH member), pass `member:/` or `member:/relative/dir` "
        "as terminal.execute's working_directory; the host routes it to that member's machine. "
        "Run commands for each member in its own shell dialect and path style. "
        "Write all artifact files inside the corresponding member project; unless the user explicitly says otherwise, "
        "do not write outside the member projects.]"
    )
    return "\n".join(lines)


#: 工作树说明的开头；历史里出现过它，说明模型看过工作树里的访问范围。
WORKTREE_SENTENCE_LEAD = "This chat runs in an isolated git worktree"
#: 离开工作树后接在 scope 末尾：只少了工作树说明，模型未必意识到已经回到主工作区。
#: 工作树说明里终端日志位置那一句的开头：日志写回原项目，不在工作树里。
WORKTREE_TERMINAL_LOG_LEAD = "Terminal logs (including commands run in this worktree) are written to "
#: 与宿主 `terminal::constants::LOG_DIR_COMPONENTS` 一致。
TERMINAL_LOG_DIR_COMPONENTS = (".stabledge", ".cache", "terminal_log")
LEFT_WORKTREE_SENTENCE = (
    "This chat is no longer in any worktree; file reads, writes, and commands run in the main workspace."
)


def _terminal_log_dir(root: str) -> str:
    """项目根下的终端日志目录，分隔符跟随根路径的风格。"""
    sep = "\\" if "\\" in root else "/"
    return sep.join([root.rstrip("\\/"), *TERMINAL_LOG_DIR_COMPONENTS]) + sep


def _worktree_sentence(info: dict) -> str:
    worktree = info.get("worktree")
    if not isinstance(worktree, dict) or not worktree.get("branch"):
        return ""
    base = worktree.get("base", "")[:_WORKTREE_BASE_PREVIEW_CHARS]
    return (
        f"{WORKTREE_SENTENCE_LEAD}: branch `{worktree['branch']}` (cut from `{base}`), "
        f"worktree directory `{worktree.get('project_root', '')}`. "
        "The working directory of file tools and the terminal is inside this worktree. "
        f"In file tools, paths under the original project `{worktree.get('origin_root', '')}` "
        "automatically land at the same place in the worktree. "
        "Paths in terminal commands are not rewritten: use relative paths in commands, "
        "and do not cd back to the original project, or you will change the main workspace. "
        f"{WORKTREE_TERMINAL_LOG_LEAD}the original project's `{_terminal_log_dir(worktree.get('origin_root', ''))}` "
        "(the worktree gets reclaimed); "
        "the relative path `.stabledge/.cache/terminal_log` in text_file automatically reads the original project's logs. "
        "The main workspace is unaffected, and its uncommitted changes are not here. "
        "When the user ends the worktree, changes are committed to this branch, "
        "the worktree directory is removed, file reads, writes, and commands return to the main workspace, "
        "and the user or you merge the branch."
    )


def _with_worktree(text: str, info: dict) -> str:
    """把工作树说明接在范围提示末尾（同一对方括号内）。"""
    sentence = _worktree_sentence(info)
    if not sentence or not text.endswith("]"):
        return text
    return f"{text[:-1]} {sentence}]"


async def get_scope_hint() -> str:
    try:
        return scope_hint_text(await get_cached_scope())
    except Exception:
        return ""


def scope_hint_text(info: dict) -> str:
    if not info:
        return ""
    try:
        scope = info.get("scope", "restricted")
        workspace = ", ".join(info.get("workspace_paths", []))
        default_cwd = info.get("default_cwd", "")

        # SSH 远程工作区:文件/命令的作用域是远端项目根,本地路径信息不适用。
        if info.get("workspace_kind") == "ssh":
            remote_root = info.get("remote_root", "")
            return (
                "\n\n[File access scope: SSH remote workspace. "
                f"Remote project root: {remote_root} (POSIX paths, / separated). "
                "File tools (text_file) and terminal both act on the remote server; "
                "relative paths resolve to the remote project root. "
                "Access boundary: only paths inside the remote project root.]"
            )

        # 多项目联调工作区：成员清单 + 跨根寻址协议。
        if info.get("workspace_kind") == WORKSPACE_KIND_COMPOSITE:
            return _with_worktree(_composite_hint(info), info)

        # 产物落盘纪律：未经用户明确同意，禁止把产物写到默认工作目录之外
        # （防止 ask_user 无应答/超时后模型自选绝对路径，把最终产物散落到
        # 用户数据目录等允许区）。
        output_discipline = (
            "Write all artifact files to the default working directory using relative paths. "
            "Unless the user explicitly names another save location, do not switch the save directory "
            "or write artifacts to absolute paths outside the default working directory."
        )

        workspace_part = f"User workspace: {workspace}. " if workspace else ""
        if scope == "restricted":
            paths = ", ".join(info.get("allowed_paths", []))
            return _with_worktree(
                "\n\n[File access scope: restricted. "
                f"Allowed directories: {paths}. "
                f"{workspace_part}"
                f"Default working directory: {default_cwd}. "
                "Relative paths resolve to the default working directory. "
                f"{output_discipline}]",
                info,
            )
        return _with_worktree(
            "\n\n[File access scope: full access. "
            f"{workspace_part}"
            f"Default working directory: {default_cwd}. "
            "Relative paths resolve to the default working directory. "
            f"{output_discipline}]",
            info,
        )
    except Exception:
        return ""
