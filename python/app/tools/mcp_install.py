"""Agent 安装本地 MCP 服务器（两段式：先 preview，再 commit）。

- 所有副作用都在宿主：preview 只解析校验、发一次性票据；commit 才写 user.db（写入即停用）。
- 审批卡由本工具在 commit 时弹（kind=``ability_install``，与 cli_install 共用），只有「批准一次 / 拒绝」；
  拒绝与超时也要把 ``deny`` 告诉宿主，让票据立即作废。
- 无人值守、专注模式一律拒绝，且不发任何请求。
- Q359：弹卡前先登记宿主审批票据，登记失败不弹卡；commit 带 ``turn_id`` / ``gate_thread_id`` 给宿主核销；
  票据被拒、外部任务会话拒绝原样回给模型并附「不要重试」（:mod:`app.install_approval.ticket`）。
- Q398：外部任务会话永远不能安装 MCP。登记带与 commit 同源的 ``gate_thread_id``，宿主在登记时就拒绝，不弹卡。
- 获批写入后有界等待所写服务器可用（用户在卡片上点「信任并启用」，:mod:`app.mcp.install_ready`），
  回执写清是否已可用、怎么调用；等待与本轮取消事件竞速，用户停止立即返回。
"""

from __future__ import annotations

import asyncio
import json
import time
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.agent.services.ability_visibility import FOCUS_MCP_INSTALL_MESSAGE, focus_mode_active, mode_blocked_text
from app.agent.services.mcp_adapter import mcp_gateway
from app.agent.services.tool_permissions import ApprovalOutcome
from app.agent.services.unattended_policy import is_unattended_metadata
from app.api.agent import cancel_state
from app.install_approval.ask import approval_id_for, ask_install_approval
from app.install_approval.constants import SOURCE_CONFIG, SUBJECT_MCP
from app.install_approval.payload import build_payload, item_from_host
from app.install_approval.rejection import rejection_receipt
from app.install_approval.ticket import install_thread_id, install_turn_id
from app.issues_gate.gate_thread import gate_thread_id
from app.mcp.errors import (
    LOCAL_MCP_CONFIG_INVALID,
    LOCAL_MCP_INSTALL_TOKEN_EXPIRED,
    LOCAL_MCP_INSTALL_UNATTENDED_DENIED,
    error_text,
)
from app.mcp.install_constants import (
    ACTION_COMMIT,
    ACTION_PREVIEW,
    INSTALL_DECISION_DENY,
    INSTALL_DECISION_ONCE,
    MCP_INSTALL_TOOL_NAME,
    MCP_SERVERS_JSON_MAX_CHARS,
    PREVIEW_CACHE_MAX,
    PREVIEW_CACHE_TTL_SECONDS,
)
from app.mcp.install_gateway import InstallResult, install_gateway
from app.mcp.install_ready import ready_receipt, wait_until_ready, written_names
from app.primitives.config import ensure_config
from app.primitives.tools import BaseTool
from app.runtime.context import current_stream_id, current_thread_id, current_tool_call_id

_SERVERS_KEY = "servers"
_TOKEN_KEY = "preview_token"
_UNATTENDED_MESSAGE = "unattended runs cannot install MCP servers; ask the user to add it in Abilities › MCP."
_SERVERS_REQUIRED_MESSAGE = "mcp_servers is required for action='preview'."
_TOKEN_REQUIRED_MESSAGE = "preview_token is required for action='commit'."
_TOKEN_UNKNOWN_MESSAGE = "preview_token is unknown or expired; call action='preview' again."
_ASYNC_ONLY_MESSAGE = "Error: mcp_install requires asynchronous execution."


class McpInstallToolInput(BaseModel):
    action_name: str = Field(
        description="Short label shown to the user, in the user's language, up to 15 Chinese characters or 10 English words.",
    )
    action: Literal["preview", "commit"] = Field(
        description="preview first; commit with the returned preview_token (the user is asked to approve on commit).",
    )
    mcp_servers: dict[str, Any] | None = Field(
        default=None,
        description=(
            "For preview: the standard mcpServers object, e.g. "
            '{"fs": {"command": "npx", "args": ["-y", "pkg"], "env": {"TOKEN": "${secret:name}"}}}. '
            "Only local stdio servers. Never put plaintext secrets; use ${secret:…} or ${env:…} references. "
            "Pass a JSON object, not a string."
        ),
    )
    preview_token: str | None = Field(
        default=None,
        description="One-time token returned by preview, used by commit.",
    )

    @field_validator("mcp_servers", mode="before")
    @classmethod
    def normalize_servers(cls, value: object) -> object:
        """兼容把嵌套 object 误编码成 JSON 字符串的模型。"""
        if not isinstance(value, str):
            return value
        if len(value) > MCP_SERVERS_JSON_MAX_CHARS:
            raise ValueError("mcp_servers JSON string is too large")
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError as exc:
            raise ValueError("mcp_servers must be a JSON object, not plain text") from exc
        if not isinstance(parsed, dict):
            raise ValueError("mcp_servers JSON string must decode to an object")
        return parsed


@dataclass(frozen=True, slots=True)
class _Preview:
    created_at: float
    thread_id: str
    servers: list[dict[str, Any]]


class _PreviewCache:
    """preview_token → 宿主给的条目摘要；commit 时组卡用。带上限与 TTL，取出即删。"""

    def __init__(self, max_entries: int = PREVIEW_CACHE_MAX, ttl_seconds: float = PREVIEW_CACHE_TTL_SECONDS) -> None:
        self._entries: OrderedDict[str, _Preview] = OrderedDict()
        self._max = max_entries
        self._ttl = ttl_seconds

    def put(self, token: str, preview: _Preview) -> None:
        self._entries[token] = preview
        self._entries.move_to_end(token)
        while len(self._entries) > self._max:
            self._entries.popitem(last=False)

    def take(self, token: str, thread_id: str, now: float) -> _Preview | None:
        preview = self._entries.pop(token, None)
        if preview is None or now - preview.created_at > self._ttl or preview.thread_id != thread_id:
            return None
        return preview

    def clear(self) -> None:
        self._entries.clear()


preview_cache = _PreviewCache()


def _failure(result: InstallResult) -> str:
    if result.rejected:  # 宿主的不可重试拒绝：原样带码，附处置提示
        return rejection_receipt(result.code, result.reason, result.message)
    return error_text(result.code, result.message)


def _servers_of(result: InstallResult) -> list[dict[str, Any]]:
    servers = result.data.get(_SERVERS_KEY)
    if not isinstance(servers, list):
        return []
    return [server for server in servers if isinstance(server, dict)]


async def run_preview(thread_id: str, mcp_servers: dict[str, Any] | None) -> str:
    if not mcp_servers:
        return error_text(LOCAL_MCP_CONFIG_INVALID, _SERVERS_REQUIRED_MESSAGE)
    result = await install_gateway().preview(thread_id, mcp_servers)
    if not result.ok:
        return _failure(result)
    token = str(result.data.get(_TOKEN_KEY) or "")
    servers = _servers_of(result)
    preview_cache.put(token, _Preview(created_at=time.monotonic(), thread_id=thread_id, servers=servers))
    return json.dumps({_TOKEN_KEY: token, _SERVERS_KEY: servers}, ensure_ascii=False)


def _index_thread_id(install_thread: str) -> str:
    """轮询索引用的对话 id：与轮内 MCP 索引 reminder 同一个缓存键（``mcp_head`` 取 ``current_thread_id``）。"""
    return str(current_thread_id.get() or install_thread)


def _turn_cancel_event(thread_id: str) -> asyncio.Event | None:
    """本轮的取消事件（与 ``midround_delivery.stream_stopping`` 同口径：没有 stream_id 时退回 thread_id）。"""
    return cancel_state._stream_cancel_events.get(current_stream_id.get() or thread_id)


async def _commit_receipt(data: Mapping[str, Any], thread_id: str) -> str:
    """获批写入成功后：有界等待本次写入的服务器可用，再按结果出回执。"""
    index_thread = _index_thread_id(thread_id)
    outcome = await wait_until_ready(
        mcp_gateway(), index_thread, written_names(data), cancel_event=_turn_cancel_event(index_thread)
    )
    return json.dumps(ready_receipt(data, outcome), ensure_ascii=False)


async def run_commit(
    *,
    thread_id: str,
    preview_token: str | None,
    metadata: Mapping[str, Any],
    config: Any,
    timeout_seconds: float,
) -> str:
    if not preview_token:
        return error_text(LOCAL_MCP_INSTALL_TOKEN_EXPIRED, _TOKEN_REQUIRED_MESSAGE)
    preview = preview_cache.take(preview_token, thread_id, time.monotonic())
    if preview is None:
        return error_text(LOCAL_MCP_INSTALL_TOKEN_EXPIRED, _TOKEN_UNKNOWN_MESSAGE)
    items = [item_from_host(server, SOURCE_CONFIG) for server in preview.servers]
    payload = build_payload(SUBJECT_MCP, preview_token, items)
    call_id = str(metadata.get("tool_call_id") or current_tool_call_id.get() or "")
    approval_id = approval_id_for(thread_id, MCP_INSTALL_TOOL_NAME, call_id)
    registered = await install_gateway().register_approval(approval_id, thread_id, preview_token, gate_thread_id())
    if not registered.ok:  # 登记不上就不弹卡：宿主不认没登记的批准（含外部会话拒绝）
        return _failure(registered)
    outcome = await ask_install_approval(
        tool_name=MCP_INSTALL_TOOL_NAME,
        payload=payload,
        approval_id=approval_id,
        metadata=metadata,
        config=config,
        timeout_seconds=timeout_seconds,
    )
    decision = INSTALL_DECISION_ONCE if outcome is ApprovalOutcome.APPROVED else INSTALL_DECISION_DENY
    result = await install_gateway().commit(thread_id, preview_token, approval_id, decision, install_turn_id(metadata))
    if not result.ok:
        return _failure(result)
    return await _commit_receipt(result.data, thread_id)


class McpInstallTool(BaseTool):
    """经宿主两段式安装本地（stdio）MCP 服务器。

    用途：把用户给的 MCP 配置写进 MCP 设置；写入时停用、未信任，用户在对话安装卡上点「信任并启用」
    （或去能力页启用）后本轮即可用 ``tool_search server:<名>`` → ``call_deferred_tool`` 调用。
    参数：``action`` 为 ``preview``（带 ``mcp_servers``，只解析不启动，返回一次性
    ``preview_token``）或 ``commit``（带 ``preview_token``，弹安装审批卡；获批写入后最多等
    ``MCP_INSTALL_READY_MAX_WAIT_SECONDS`` 秒，等所写服务器启用并出现在索引里，用户停止、
    或服务器已标故障 / 配置无效 / 未信任时立即返回）；
    ``action_name`` 是给用户看的短标签。
    返回：成功时 JSON（preview 为条目与风险；commit 为 ``written``、``enabled``、``available_now``、
    ``not_enabled_yet``、``how_to_use`` 与 ``note``，起不来时另带 ``failed_to_start``）；失败时 ``Error: LOCAL_MCP_*: 说明``。
    边界：配置含明文密钥直接拒绝（改用 ``${secret:name}`` / ``${env:NAME}``）；票据单次有效、只认本对话；
    无人值守任务一律拒绝；审批卡只能单次批准，不进「本轮全部允许」。
    """

    name: str = MCP_INSTALL_TOOL_NAME
    description: str = (
        "Install local (stdio) MCP servers into the user's MCP settings through the Host. "
        "Always call action='preview' with mcp_servers first; then call action='commit' with the "
        "returned preview_token, which asks the user to approve. Config must not contain plaintext "
        "secrets: use ${secret:name} or ${env:NAME} references. Installed servers start disabled; after "
        "approval commit waits briefly for the user to click 'Trust and enable' on the install card. Once "
        'enabled they work in this same turn: tool_search "server:<name>" then call_deferred_tool. '
        "Do not end the turn just because a server is not enabled yet. "
        "The app UI calls MCP servers connectors (Chinese 连接器); use that word with the user."
    )
    args_schema: type[BaseModel] = McpInstallToolInput

    def _run(self, *args: Any, **kwargs: Any) -> str:
        return _ASYNC_ONLY_MESSAGE

    async def _arun(
        self,
        action_name: str,
        action: str,
        mcp_servers: dict[str, Any] | None = None,
        preview_token: str | None = None,
    ) -> str:
        from app.config import config as app_config

        config = ensure_config()
        metadata = dict(config.get("metadata") or {})
        if is_unattended_metadata(metadata):
            return error_text(LOCAL_MCP_INSTALL_UNATTENDED_DENIED, _UNATTENDED_MESSAGE)
        if focus_mode_active(metadata):  # 专注模式不安装：不请求宿主、不弹卡
            return mode_blocked_text(FOCUS_MCP_INSTALL_MESSAGE)
        thread_id = install_thread_id(metadata, config)
        if action == ACTION_PREVIEW:
            return await run_preview(thread_id, mcp_servers)
        if action == ACTION_COMMIT:
            return await run_commit(
                thread_id=thread_id,
                preview_token=preview_token,
                metadata=metadata,
                config=config,
                timeout_seconds=app_config.approval_timeout_seconds,
            )
        return f"Error: unknown mcp_install action '{action}'."


ALL_MCP_INSTALL_TOOLS = [McpInstallTool()]
