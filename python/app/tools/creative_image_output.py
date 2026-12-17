"""creative_image 产物落盘：存进当前对话的工作目录 ``generated-images/``。

工作目录只认宿主给的答案，sidecar 不自己拼默认路径：

- 这条对话在本机有没有工作目录，看宿主按对话解析的 scope（``default_cwd``，会话工作树另有
  ``worktree.project_root``）；
- 具体落点交给 ``/secure/path/classify`` 按对话解析相对路径：项目对话 → 项目根，全局对话 →
  全局项目目录，会话工作树里的对话 → 工作树里的项目目录，与文件工具写相对路径同一口径。

宿主解析出的落点必须放行、并且在该对话的工作目录里，才写进去；否则走兜底，见
:func:`_private_out_path`。工具结果始终返回绝对路径，view_image 与自动附图直接读它。
"""

from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import Any

import httpx

from app.api.agent.image_path_guard import local_workspace_roots
from app.config import config
from app.runtime.context import current_thread_id
from app.tools.creative_image_constants import (
    CONVERSATION_OUT_DIR,
    GENERATED_IMAGES_DIR,
    PATH_DECISION_ALLOW,
)
from app.tools.creative_image_http import _download_image, _proxy
from app.tools.creative_image_modes import CreativeImageError

logger = logging.getLogger(__name__)


async def _thread_scope() -> dict[str, Any]:
    # 懒加载：工具模块加载时不拉起整个 prompts 包（与 delegate_definition 同做法）。
    from app.agent.prompts.scope_hint import get_cached_scope

    return await get_cached_scope()


def _normalize(path: object) -> str:
    from app.agent.prompts.scope_hint import normalize_path

    return normalize_path(path)


def _is_within(path: str, root: str) -> bool:
    path_key = os.path.normcase(_normalize(path))
    root_key = os.path.normcase(_normalize(root))
    if not root_key:
        return False
    try:
        return os.path.commonpath([path_key, root_key]) == root_key
    except ValueError:
        # 不同盘符、本机路径对远端 POSIX 路径时 commonpath 抛错，视为不在工作目录内。
        return False


async def _workspace_target(filename: str, thread_id: str | None) -> str | None:
    """宿主解析出的工作目录内落点（绝对路径）；拿不到工作目录时返回 None。"""
    if not thread_id:
        return None
    roots = local_workspace_roots(await _thread_scope())
    if not roots:
        return None
    try:
        classified = await _proxy().path_classify(f"{GENERATED_IMAGES_DIR}/{filename}", thread_id=thread_id)
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("creative_image workspace target unavailable: error_type=%s", type(exc).__name__)
        return None
    resolved = _normalize(classified.get("resolved_path"))
    if classified.get("decision") != PATH_DECISION_ALLOW or not Path(resolved).is_absolute():
        return None
    # 联调组排序第一项是 SSH 成员、或全局目录未配置时，宿主会把相对路径解析到工作目录以外
    # （Projects home 默认值 / 用户数据根），这种落点不能用。
    return resolved if any(_is_within(resolved, root) for root in roots) else None


def _private_out_path(filename: str, thread_id: str | None) -> str:
    # 兜底：拿不到工作目录时（全局目录没配置、SSH 对话的工作目录在远端、宿主解析的落点不在
    # 工作目录内或未放行、查询失败），退回对话私有目录，保证已付费生成的图不丢。
    # 这里与改动前的落点完全一致，历史对话里的旧图也都在这里，照常显示。
    if config.conversations_dir and thread_id:
        return str(Path(config.conversations_dir) / thread_id / CONVERSATION_OUT_DIR / filename)
    return f"{CONVERSATION_OUT_DIR}/{filename}"


async def _absolute_result_path(path: str, thread_id: str | None) -> str:
    """相对路径由宿主按对话工作目录解析；必须换成绝对路径，view_image 与自动附图才读得到。"""
    if Path(path).is_absolute():
        return path
    classified = await _proxy().path_classify(path, thread_id=thread_id)
    resolved = _normalize(classified.get("resolved_path"))
    if not resolved or not Path(resolved).is_absolute():
        raise CreativeImageError(f"无法解析生图产物的绝对路径: {path}")
    return resolved


async def save_results(task_id: str, urls: list[str]) -> list[str]:
    """下载生图结果并经宿主文件网关落盘，返回可直接读取的绝对路径。"""
    paths: list[str] = []
    task_fragment = re.sub(r"[^A-Za-z0-9_-]", "", task_id)[:32] or "result"
    thread_id = current_thread_id.get()
    for index, url in enumerate(urls, start=1):
        data, extension = await _download_image(url)
        filename = f"creative-image-{task_fragment}-{index}.{extension}"
        requested_path = await _workspace_target(filename, thread_id) or _private_out_path(filename, thread_id)
        output = await _proxy().file_write_bytes(
            requested_path,
            data,
            thread_id=thread_id,
        )
        # 宿主只对写进对话私有目录的文件回 agent_output，写进工作目录时为 None。它的 stored_path
        # 是相对 conversations_dir 的持久化标识，不能直接交给 fs_read_image_thumbnail，
        # 所以工具结果一律返回可直接读的绝对路径。
        if isinstance(output, dict) and not output.get("stored_path"):
            raise CreativeImageError("Host 未返回生图产物路径")
        paths.append(await _absolute_result_path(requested_path, thread_id))
    return paths


__all__ = ["save_results"]
