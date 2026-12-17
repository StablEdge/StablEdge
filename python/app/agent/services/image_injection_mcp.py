"""MCP 工具结果里的图片：经 Security Gateway 落进对话附件目录，再走按路径的原生图片块注入。

写法与 ``creative_image`` 保存生图产物相同：sidecar 不直接写盘，而是调
``RustSecurityProxy.file_write_bytes`` → 宿主 ``/secure/file/write``（``fs_guard`` 校验），目标是
宿主下发的 ``conversations_dir`` 下 ``{thread_id}/in/``（与截图同目录，``image_path_guard`` 的合法根）。
落盘之后 MCP 图片与截图没有区别：``image_injection`` 按结果文本里的路径注入，
``image_payload_store`` 压缩并缓存，下一轮 ``image_injection_replay`` 按落库路径从缓存重建。

先校验后落盘：mime 白名单、单张 / 总量 / 张数上限都在 ``image_blocks.select_images`` 判定，
超限的不落盘；文件名由调用 id 与序号生成，服务器给的字符串不进路径。任何一步失败（非多模态、
没有 thread_id、scope 未下发、宿主写入失败）都只让这张图回落为占位文本，工具调用本身照常成功。
"""

from __future__ import annotations

import base64
import binascii
import logging
import os
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from app.config import config
from app.mcp.constants import CALL_STATUS_OK
from app.mcp.gateway import McpCallResult
from app.mcp.image_blocks import ATTACH_SUBDIR, UNTRUSTED_NOTE, attached_paths, image_file_name, select_images
from app.mcp.naming import parse_mcp_tool_name
from app.mcp.result_format import server_label
from app.runtime.context import current_thread_id
from app.scope_guard import ScopeNotPushedError, require_scope
from app.security_proxy import RustSecurityProxy
from app.tools.image_analysis_constants import MODEL_SUPPORTS_VISION_METADATA_KEY

logger = logging.getLogger(__name__)

_SCOPE_FIELD = "conversations_dir"
#: 宿主 ``/secure/file/write`` 成功时 ``agent_output`` 里的持久化标识字段（与 creative_image 同口径）。
_STORED_PATH_KEY = "stored_path"


def _proxy() -> RustSecurityProxy:
    return RustSecurityProxy(config.rust_security_url)


def _attach_dir(thread_id: str) -> Path | None:
    try:
        require_scope(_SCOPE_FIELD)
    except ScopeNotPushedError:
        return None
    return Path(config.conversations_dir) / thread_id / ATTACH_SUBDIR


def _stored(output: Any) -> bool:
    """``agent_output`` 为空（写在 ``out/`` 之外时宿主不回产物卡）视为成功；给了产物卡就要有路径。"""
    return not isinstance(output, Mapping) or bool(output.get(_STORED_PATH_KEY))


async def _write(path: Path, data: str, thread_id: str) -> bool:
    try:
        raw = base64.b64decode(data, validate=True)
        return _stored(await _proxy().file_write_bytes(str(path), raw, thread_id=thread_id))
    except (binascii.Error, ValueError):
        return False
    except Exception:
        logger.warning("MCP image write via security gateway failed; falling back to placeholder", exc_info=True)
        return False


async def attach_mcp_images(
    result: McpCallResult,
    *,
    call_id: str,
    thread_id: str,
    metadata: Mapping[str, Any],
) -> dict[int, str]:
    """把能附上的图片落盘，返回 ``{内容块序号: 落盘路径}``；空表示全部回落为占位文本。"""
    if result.status != CALL_STATUS_OK or not metadata.get(MODEL_SUPPORTS_VISION_METADATA_KEY) or not thread_id:
        return {}
    candidates = select_images(result.content)
    directory = _attach_dir(thread_id) if candidates else None
    if directory is None:
        return {}
    attached: dict[int, str] = {}
    for seq, candidate in enumerate(candidates, start=1):
        path = directory / image_file_name(call_id, seq, candidate.mime)
        if await _write(path, candidate.data, thread_id):
            attached[candidate.index] = str(path)
    return attached


def _normalized_dir(directory: Path | str) -> str:
    """规范化目录用于比较：折叠 ``..`` 与分隔符，Windows 下不区分大小写。"""
    return os.path.normcase(os.path.normpath(str(directory)))


def _mcp_image_paths(tool_result: Mapping[str, Any]) -> list[str]:
    """本次调用的附图路径，且父目录必须正是本对话的附件目录；拿不到对话或 scope 时为空。"""
    thread_id = str(current_thread_id.get() or "")
    directory = _attach_dir(thread_id) if thread_id else None
    if directory is None:
        return []
    expected = _normalized_dir(directory)
    found = attached_paths(str(tool_result.get("output") or ""), str(tool_result.get("tool_call_id") or ""))
    return [path for path in found if _normalized_dir(Path(path).parent) == expected]


def mcp_image_extractor(tool_result: Mapping[str, Any]) -> Callable[[Mapping[str, Any]], list[str]] | None:
    """``image_injection`` 的路径提取器：MCP 工具结果取「图片已附上」行的路径，其他工具返回 None。"""
    return _mcp_image_paths if parse_mcp_tool_name(str(tool_result.get("tool_name") or "")) else None


def mcp_image_note(tool_result: Mapping[str, Any]) -> str:
    """附图索引里每张 MCP 图片前的不可信标注；非 MCP 工具返回空串（原有附图文字逐字不变）。"""
    parsed = parse_mcp_tool_name(str(tool_result.get("tool_name") or ""))
    return UNTRUSTED_NOTE.format(server=server_label(parsed.server)) if parsed else ""


__all__ = ["attach_mcp_images", "mcp_image_extractor", "mcp_image_note"]
