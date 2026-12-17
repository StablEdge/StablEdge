"""图片附件读取根目录守卫（Q161⑧）。

sidecar 读取图片原文件前必须确认路径落在 Host 经 `/api/v1/settings/scope`
下发的合法根之下：`conversations_dir`（对话 in/ 与 out/ 附件、截图、生图产物）
与 `workspace_root`（view_image 读取项目内图片）。`user_root` 整体含凭据与
数据库，不作为图片根。

隔离工作树另算一类根：子代理沙箱池 `{user_root}/worktrees/sandboxes/<repo_key>/<slot>`
与会话级工作树 `{user_root}/worktrees/<id>/`。这些请求里下发的 `workspace_root` 仍是
主项目（子代理只经 `fs_scope_override` 切换文件 / 终端网关的作用域），所以从已下发的
`user_root` 推出 `worktrees` 根，只放行它的**子目录**里的文件；直接放在 `worktrees/`
下的元数据（`<id>.json`）与 user_root 的其它子树仍拒绝。媒体类型白名单在下游
（image_media / image_injection）照旧生效，这里只管路径。

当前对话的本机工作目录也算一类根：`workspace_root` 是进程级的活动项目，多窗口或后台对话里
它可能是别的项目，生图存进本对话工作目录的图会被误拒。它取自请求开始时冻结的宿主 scope
快照（`default_cwd`）；SSH 对话的工作目录在远端，不算；与 `user_root` 互相包含的目录也不算。

判定先 `resolve(strict=True)` 跟随 `..`、符号链接与 junction 再比较，
任一根未下发时该根不参与；全部未下发则 fail-closed，一律拒绝。
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

from app.config import config

logger = logging.getLogger(__name__)

IMAGE_PATH_OUTSIDE_SCOPE = "IMAGE_PATH_OUTSIDE_SCOPE"
SKIP_OUTSIDE_SCOPE = "outside_scope"

# Windows 扩展长度前缀：宿主 canonicalize 产出的路径带此前缀，比较前统一剥离。
_WIN_EXTENDED_UNC_PREFIX = "\\\\?\\UNC\\"
_WIN_UNC_PREFIX = "\\\\"
_WIN_EXTENDED_PREFIX = "\\\\?\\"

# 与 Rust `state::paths::WORKTREES`（`{user_root}/worktrees`）同值；沙箱池是其下的
# `git_worktree::sandbox::SANDBOXES_DIR`（`sandboxes`），由“至少两级”规则一并覆盖。
WORKTREES_DIRNAME = "worktrees"
# 工作树根下放行的最小相对深度：`<id>/<文件>`，排除直接位于 `worktrees/` 的元数据。
_WORKTREE_MIN_DEPTH = 2


def _strip_extended_prefix(raw: str) -> str:
    if raw.startswith(_WIN_EXTENDED_UNC_PREFIX):
        return _WIN_UNC_PREFIX + raw[len(_WIN_EXTENDED_UNC_PREFIX) :]
    if raw.startswith(_WIN_EXTENDED_PREFIX):
        return raw[len(_WIN_EXTENDED_PREFIX) :]
    return raw


def _canonical(raw: str, *, strict: bool = True) -> Path | None:
    """展开 `~` 并 resolve；strict 时路径不存在或无法解析返回 None。"""
    try:
        resolved = Path(_strip_extended_prefix(raw)).expanduser().resolve(strict=strict)
    except (OSError, RuntimeError, ValueError):
        return None
    return Path(_strip_extended_prefix(str(resolved)))


def allowed_image_roots() -> list[Path]:
    """返回已下发且存在的合法图片根（已 resolve）。"""
    roots: list[Path] = []
    for raw in (config.conversations_dir, config.workspace_root):
        if not raw or not raw.strip():
            continue
        root = _canonical(raw)
        if root is not None and root.is_dir():
            roots.append(root)
    return roots


def worktrees_root() -> Path | None:
    """从已下发的 user_root 推出工作树根（已 resolve）；未下发或不存在返回 None。"""
    user_root = config.user_root
    if not user_root or not user_root.strip():
        return None
    root = _canonical(str(Path(_strip_extended_prefix(user_root)) / WORKTREES_DIRNAME))
    return root if root is not None and root.is_dir() else None


def _is_within(path: Path, root: Path) -> bool:
    path_key = os.path.normcase(str(path))
    root_key = os.path.normcase(str(root))
    try:
        return os.path.commonpath([path_key, root_key]) == root_key
    except ValueError:
        # 不同盘符 / 绝对与相对混用时 commonpath 抛错，视为不在根内。
        return False


def _in_worktree_subdir(path: Path) -> bool:
    root = worktrees_root()
    if root is None or not _is_within(path, root):
        return False
    relative = os.path.relpath(os.path.normcase(str(path)), os.path.normcase(str(root)))
    return len(Path(relative).parts) >= _WORKTREE_MIN_DEPTH


def local_workspace_roots(scope: dict) -> list[str]:
    """宿主 scope 里该对话在本机的工作目录（`default_cwd` 与会话工作树 `project_root`）。

    SSH 对话的工作目录在远端，本机的图片工具读不到，不算。
    """
    # 懒加载：prompts 包初始化链较长，避免与本模块的导入方形成循环。
    from app.agent.prompts.runtime_hint import WORKSPACE_KIND_SSH

    if scope.get("workspace_kind") == WORKSPACE_KIND_SSH:
        return []
    roots = [str(scope.get("default_cwd") or "")]
    worktree = scope.get("worktree")
    if isinstance(worktree, dict):
        roots.append(str(worktree.get("project_root") or ""))
    return [root for root in roots if root]


def thread_workspace_roots() -> list[Path]:
    """当前请求所属对话的本机工作目录（已 resolve）；不在 Agent 请求内时为空。"""
    from app.agent.prompts.scope_hint import current_scope_snapshot

    scope = current_scope_snapshot.get()
    if not scope:
        return []
    user_root = _canonical(config.user_root) if config.user_root and config.user_root.strip() else None
    roots: list[Path] = []
    for raw in local_workspace_roots(scope):
        root = _canonical(raw)
        if root is None or not root.is_dir():
            continue
        if user_root is not None and (_is_within(root, user_root) or _is_within(user_root, root)):
            continue
        roots.append(root)
    return roots


def _in_scope(path: Path) -> bool:
    roots = [*allowed_image_roots(), *thread_workspace_roots()]
    return any(_is_within(path, root) for root in roots) or _in_worktree_subdir(path)


def resolve_allowed_image_path(raw: str) -> Path | None:
    """把附件路径解析为合法根内的真实文件路径；不合法返回 None。

    空路径、不存在、不是普通文件、resolve 后落在所有合法根之外（含 `..`、
    符号链接、junction 逃逸）均返回 None。根外拒绝时记 warning（只记错误码，
    不记路径，避免把本机路径写进日志）。
    """
    if not raw or not raw.strip():
        return None
    target = _canonical(raw)
    if target is None or not target.is_file():
        return None
    if _in_scope(target):
        return target
    logger.warning("Image attachment rejected: code=%s", IMAGE_PATH_OUTSIDE_SCOPE)
    return None


def image_path_in_scope(raw: str) -> bool:
    """非严格判定：路径（可能已被删除）resolve 后是否仍在合法根内。

    仅用于放行“按原路径查已压缩缓存”：原图消失后仍可从 sidecar 自己写的
    缓存恢复历史附件，但根外路径连缓存映射也不查。存在的前缀照样跟随
    符号链接 / junction，`..` 照样折叠。
    """
    if not raw or not raw.strip():
        return False
    target = _canonical(raw, strict=False)
    if target is None:
        return False
    return _in_scope(target)


def rejection_reason(raw: str, *, not_a_file: str) -> str:
    """拒绝原因：文件真实存在但落在根外记越权，否则沿用调用方的 not_a_file。"""
    if not raw or not raw.strip():
        return not_a_file
    target = _canonical(raw)
    if target is None or not target.is_file():
        return not_a_file
    return SKIP_OUTSIDE_SCOPE


__all__ = [
    "IMAGE_PATH_OUTSIDE_SCOPE",
    "SKIP_OUTSIDE_SCOPE",
    "WORKTREES_DIRNAME",
    "allowed_image_roots",
    "image_path_in_scope",
    "local_workspace_roots",
    "worktrees_root",
    "rejection_reason",
    "resolve_allowed_image_path",
    "thread_workspace_roots",
]
