"""宿主沙箱 / 分支接口返回的组合约束错误：``code: message`` 拆成结构化错误交给主 Agent（方案 §3.1）。

``repo_required`` 的消息末尾带候选仓库（宿主 ``repo_scope::CANDIDATES_MARKER`` 后接 JSON 数组），
这里拆成 ``error.candidates``，主 Agent 直接从里面挑一个填 ``repo``。
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from app.security_proxy import _extract_gateway_error

#: 宿主错误消息前缀里原样交给主 Agent 的错误码。
HOST_ERROR_CODES = frozenset(
    {
        "branch_exists",
        "unknown_branch",
        "branch_busy",
        "integration_pending",
        "sandbox_pool_full",
        # 5c 影子仓库：非 git 项目不能提交；快照新文件过多（排除规则漏了大目录）。
        "not_a_git_repo",
        "shadow_too_large",
        # 0.4.4 按仓库定位：执行根目录下有多个仓库要指定；repo 不合法；同一仓库两个检出的集成分支冲突。
        "repo_required",
        "repo_invalid",
        "integration_base_mismatch",
        # integration_apply(commit=true) 提交失败：已回滚；或回滚失败、改登记进「本对话改动」。
        "apply_commit_rolled_back",
        "apply_rollback_failed",
        # 0.4.5 对话换了项目：集成分支属于原项目，不能应用（宿主 sandbox/codes.rs）。
        "integration_out_of_scope",
    }
)
#: 与宿主 ``git_worktree::sandbox::repo_scope::CANDIDATES_MARKER`` 一致。
CANDIDATES_MARKER = " candidates="


def gateway_message(error: Exception) -> str:
    if isinstance(error, httpx.HTTPStatusError):
        return _extract_gateway_error(error.response)
    return str(error)


def host_error(error: Exception) -> tuple[str, str] | None:
    """宿主的组合约束错误（``branch_busy: …``）拆成 ``(code, message)``；其它错误返回 ``None``。"""
    code, sep, rest = gateway_message(error).partition(": ")
    if sep and code.strip() in HOST_ERROR_CODES:
        return code.strip(), rest.strip()
    return None


def _split_candidates(message: str) -> tuple[str, list[str]]:
    text, sep, tail = message.rpartition(CANDIDATES_MARKER)
    if not sep:
        return message, []
    try:
        parsed = json.loads(tail)
    except ValueError:
        return message, []
    if not isinstance(parsed, list):
        return message, []
    return text.strip(), [str(item) for item in parsed]


def error_json(code: str, message: str) -> str:
    """结构化错误 JSON；消息里带候选时拆成 ``candidates``。"""
    text, candidates = _split_candidates(message)
    payload: dict[str, Any] = {"code": code, "message": text}
    if candidates:
        payload["candidates"] = candidates
    return json.dumps({"error": payload}, ensure_ascii=False)


def known_error_json(error: Exception) -> str | None:
    """宿主组合约束错误的 JSON；不是这类错误时返回 ``None``。"""
    known = host_error(error)
    return error_json(*known) if known else None
