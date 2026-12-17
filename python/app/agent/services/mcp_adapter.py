"""本地 MCP 的框架转接点（设计 §12.1 方案 C、§12.4）：唯一把 ``app.mcp`` 接进 Agent 的地方。

- 检索：``tool_search`` 追加的 MCP 条目在 ``mcp_search``（共用这里的网关与可见性判断）；
- 调用：``call_deferred_tool(name="mcp__…")`` 在 tool_node 入口被解包成 ``mcp__…``，执行时
  ``tool_map`` 里没有这个名字，由 :func:`mcp_dynamic_tool` 临时给出一个 :class:`McpTool`，因此
  团队守门、模式守门、无人值守守门都按真实工具名照常生效；
- 审批由宿主判定，要问人时回 ``approval_required``，这里弹卡（``mcp_approval``）后带着选择重试；
  无人值守不等人：白名单外直接回 ``LOCAL_MCP_APPROVAL_REQUIRED``；
- 一张卡选了会留下放行记录的选择并生效后，同对话同服务器还在等的卡被唤醒：各自不带审批再问宿主一次，
  不再要审批就用这次的结果并发 ``mcp_approval_released``，否则接着等同一张卡。

宿主不可用（没有端口、连不上、没有路由）时：检索不追加任何条目，``mcp__…`` 仍是未知工具——
与接入前的行为完全一致。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Mapping
from contextvars import ContextVar
from time import perf_counter
from typing import Any

from app.agent.custom_event_dispatch import emit_custom_event
from app.agent.eventbus.names import (
    CUSTOM_EVENT_MCP_APPROVAL_RELEASED,
    CUSTOM_EVENT_MCP_TOOL_FINISHED,
    CUSTOM_EVENT_MCP_TOOL_STARTED,
)
from app.agent.services.ability_visibility import agent_tools_hidden_for_mode, mcp_mode_blocked_text
from app.agent.services.image_injection_mcp import attach_mcp_images
from app.agent.services.mcp_approval import approval_id_for, ask_mcp_approval, nudge_waiting_cards
from app.agent.services.mcp_call_payload import call_payload, recheck_payload, retry_payload
from app.agent.services.mcp_progress import forward_progress
from app.agent.services.unattended_policy import META_UNATTENDED_ALLOWED_TOOLS, is_unattended_metadata
from app.mcp.allowlist import mcp_allowlist_match
from app.mcp.approval_release_constants import SAFETY_AUTO_ALLOWED_KEY, SERVER_RULE_ALLOWED_KEY
from app.mcp.constants import (
    CALL_STATUS_APPROVAL_REQUIRED,
    CALL_STATUS_OK,
    FINISH_STATUS_CANCELLED,
    FINISH_STATUS_DENIED,
    FINISH_STATUS_ERROR,
    FINISH_STATUS_OK,
    FINISHED_TRUNCATED_KEY,
)
from app.mcp.errors import LOCAL_MCP_PROTOCOL_ERROR, denied_text, error_text, unattended_required_text
from app.mcp.gateway import McpCallResult, McpGateway, default_gateway
from app.mcp.naming import is_mcp_tool_name, parse_mcp_tool_name
from app.mcp.result_format import call_result_text
from app.primitives.config import RunnableConfig, ensure_config
from app.primitives.tools import BaseTool
from app.runtime.context import current_thread_id, current_tool_call_id, current_turn_id
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME

logger = logging.getLogger(__name__)

#: 宿主第一次回 approval_required、用户同意后带选择重试；重试仍要审批就是协议错误，不再弹卡。
_REPEATED_APPROVAL_MESSAGE = "宿主在用户确认后仍要求审批。"
MCP_TOOL_DESCRIPTION = "Tool provided by an external MCP server (called via call_deferred_tool)."
#: 宽松的参数 Schema：参数由宿主按工具的 inputSchema 校验，sidecar 原样透传。
_OPEN_SCHEMA: dict[str, Any] = {"type": "object", "properties": {}, "additionalProperties": True}

#: langchain 会把名叫 ``config`` / ``callbacks`` 等的参数当成运行时参数吞掉；原始参数经这里传给 ``_arun``。
_raw_arguments: ContextVar[dict[str, Any] | None] = ContextVar("mcp_raw_arguments", default=None)

_gateway_override: McpGateway | None = None


def set_gateway_for_tests(gateway: McpGateway | None) -> None:
    """单测注入假网关；传 None 恢复默认。"""
    global _gateway_override
    _gateway_override = gateway


def mcp_gateway() -> McpGateway:
    """当前使用的网关客户端（单测可用 :func:`set_gateway_for_tests` 替换）。"""
    return _gateway_override if _gateway_override is not None else default_gateway()


def mcp_visible(metadata: Mapping[str, Any]) -> bool:
    """本轮能不能用 MCP：宿主可用，且会话模式是 Agent Lite / Complex（与 CLI 共用模式判断）。

    Chat、Plan、专注、办公室团队、Task Builder 都隐藏（``agent_tools_hidden_for_mode``）。
    """
    if agent_tools_hidden_for_mode(metadata):
        return False
    return mcp_gateway().available


def mcp_thread_id(metadata: Mapping[str, Any], config: Mapping[str, Any] | None = None) -> str:
    """本次调用所属对话：依次取 metadata、config.configurable、运行时上下文里的 thread_id。"""
    thread_id = str(metadata.get("thread_id") or "")
    if not thread_id and config is not None:
        configurable = config.get("configurable")
        if isinstance(configurable, Mapping):
            thread_id = str(configurable.get("thread_id") or "")
    return thread_id or str(current_thread_id.get() or "")


def _finish_status(result: McpCallResult) -> str:
    return FINISH_STATUS_OK if result.status == CALL_STATUS_OK and not result.is_error else FINISH_STATUS_ERROR


async def _call_with_progress(payload: dict[str, Any], event: dict[str, Any], config: Any) -> McpCallResult:
    """发起调用，等待期间转发宿主进度（审批等待时不轮询）。"""
    gateway = mcp_gateway()
    async with forward_progress(gateway, str(payload.get("call_id") or ""), event, emit_custom_event, config):
        return await gateway.call(payload)


async def _approve_and_retry(
    *,
    tool_name: str,
    arguments: dict[str, Any],
    payload: dict[str, Any],
    first: McpCallResult,
    metadata: Mapping[str, Any],
    config: Any,
    event: dict[str, Any],
) -> tuple[McpCallResult | None, str]:
    """弹确认卡；拒绝时返回 (None, 拒绝回执)，同意时带选择重新调用。

    等待期间若被同服务器另一张卡的放行唤醒且宿主已不要审批，直接用复查那次的结果。
    """
    from app.config import config as app_config

    approval_id = approval_id_for(payload["thread_id"], tool_name, str(payload.get("call_id") or ""))
    released: list[McpCallResult] = []

    async def recheck() -> bool:
        result = await _call_with_progress(recheck_payload(payload), event, config)
        if result.status == CALL_STATUS_APPROVAL_REQUIRED:
            return False
        released.append(result)
        await emit_custom_event(CUSTOM_EVENT_MCP_APPROVAL_RELEASED, {**event, "approval_id": approval_id}, config)
        return True

    answer = await ask_mcp_approval(
        tool_name=tool_name,
        arguments=arguments,
        approval=first.approval,
        approval_id=approval_id,
        metadata=metadata,
        config=config,
        timeout_seconds=app_config.approval_timeout_seconds,
        recheck=recheck,
    )
    if released:
        return released[0], ""
    if answer.decision.denied:
        return None, denied_text(tool_name, answer.decision.note)
    retry = retry_payload(payload, str(first.approval.get("approval_id") or ""), answer.decision)
    result = await _call_with_progress(retry, event, config)
    if result.status == CALL_STATUS_APPROVAL_REQUIRED:
        return McpCallResult(status="error", code=LOCAL_MCP_PROTOCOL_ERROR, message=_REPEATED_APPROVAL_MESSAGE), ""
    server = str(event.get("server") or "")
    if woken := nudge_waiting_cards(approval_id, server, answer.decision.decision):
        logger.info("mcp approval %s released %d waiting card(s) on %s", approval_id, len(woken), server)
    return result, ""


async def call_mcp(tool_name: str, arguments: dict[str, Any], metadata: Mapping[str, Any], config: Any) -> str:
    """执行一次 MCP 工具调用，返回给模型的文本（结果已包成不可信内容）。"""
    parsed = parse_mcp_tool_name(tool_name)
    if parsed is None:
        return error_text(LOCAL_MCP_PROTOCOL_ERROR, f"不是合法的 MCP 工具名：{tool_name}")
    if agent_tools_hidden_for_mode(metadata):  # 凭名字直接调：只有 Agent Lite / Complex 放行，不问宿主
        return mcp_mode_blocked_text(tool_name)
    unattended = is_unattended_metadata(dict(metadata))
    allow_match = mcp_allowlist_match(tool_name, metadata.get(META_UNATTENDED_ALLOWED_TOOLS) or [])
    if unattended and not allow_match:
        return unattended_required_text(tool_name)
    call_id = str(metadata.get("tool_call_id") or current_tool_call_id.get() or "")
    payload = call_payload(
        tool_name=tool_name,
        arguments=arguments,
        thread_id=mcp_thread_id(metadata, config if isinstance(config, Mapping) else None),
        turn_id=str(current_turn_id.get() or ""),
        call_id=call_id,
        metadata=metadata,
        unattended=unattended,
        allow_match=allow_match,
    )
    event = {"tool_call_id": call_id, "name": tool_name, "server": parsed.server, "tool": parsed.tool}
    started_at = perf_counter()
    await emit_custom_event(CUSTOM_EVENT_MCP_TOOL_STARTED, {**event, "request_id": payload["request_id"]}, config)
    status, code, truncated = FINISH_STATUS_ERROR, "", False
    marks: dict[str, bool] = {}  # 宿主没弹卡的放行原因，只带为 true 的
    try:
        result: McpCallResult | None = await _call_with_progress(payload, event, config)
        text = ""
        if result.status == CALL_STATUS_APPROVAL_REQUIRED:
            if unattended:
                result, text = None, unattended_required_text(tool_name)
            else:
                result, text = await _approve_and_retry(
                    tool_name=tool_name,
                    arguments=arguments,
                    payload=payload,
                    first=result,
                    metadata=metadata,
                    config=config,
                    event=event,
                )
                status = FINISH_STATUS_DENIED if result is None else status
        if result is not None:
            status, code, truncated = _finish_status(result), result.code, result.truncated
            marks = _approval_marks(result)
            attached = await attach_mcp_images(
                result, call_id=call_id, thread_id=payload["thread_id"], metadata=metadata
            )
            text = call_result_text(parsed.server, parsed.tool, result, attached)
    except asyncio.CancelledError:
        status = FINISH_STATUS_CANCELLED
        raise
    finally:
        duration_ms = int((perf_counter() - started_at) * 1000)
        finished = {**event, "status": status, "duration_ms": duration_ms, **({"code": code} if code else {})}
        if truncated:
            finished[FINISHED_TRUNCATED_KEY] = True
        # 工具卡据此标「未开安全确认，自动放行」/「按服务器放行」
        finished.update(marks)
        await _emit_finished(finished, config)
    return text


def _approval_marks(result: McpCallResult) -> dict[str, bool]:
    """宿主没弹卡就放行的原因（安全档关 / 按服务器放行），只带为 true 的。"""
    marks = {SAFETY_AUTO_ALLOWED_KEY: result.safety_auto_allowed, SERVER_RULE_ALLOWED_KEY: result.server_rule_allowed}
    return {key: True for key, on in marks.items() if on}


async def _emit_finished(payload: dict[str, Any], config: Any) -> None:
    # 取消时当前任务已被标记取消，派发事件本身也可能被打断；吞掉即可，工具卡由 tool_result 收尾。
    try:
        await emit_custom_event(CUSTOM_EVENT_MCP_TOOL_FINISHED, payload, config)
    except asyncio.CancelledError:
        logger.debug("mcp_tool_finished dropped on cancel")


class McpTool(BaseTool):
    """一次 MCP 调用的临时工具对象：名字是规范名，参数原样透传给宿主。"""

    name: str
    description: str = MCP_TOOL_DESCRIPTION
    args_schema: Any = _OPEN_SCHEMA

    async def ainvoke(self, input: Any, config: RunnableConfig | None = None, **kwargs: Any) -> Any:
        token = _raw_arguments.set(dict(input) if isinstance(input, Mapping) else {})
        try:
            return await super().ainvoke(input, config, **kwargs)
        finally:
            _raw_arguments.reset(token)

    def _run(self, *args: Any, **kwargs: Any) -> str:
        raise NotImplementedError("MCP tools are async only")

    async def _arun(self, *args: Any, **kwargs: Any) -> str:
        config = ensure_config()
        raw = _raw_arguments.get()
        arguments = dict(raw) if raw is not None else dict(kwargs)
        return await call_mcp(self.name, arguments, dict(config.get("metadata") or {}), config)


def mcp_dynamic_tool(tool_name: str, tool_map: Mapping[str, BaseTool]) -> BaseTool | None:
    """``tool_map`` 里没有的 ``mcp__…`` 名：本轮带延迟元工具且宿主可用时给出临时工具，否则 None。

    子代理、Task Builder 等不带 ``call_deferred_tool`` 的工具集拿不到 MCP，``mcp__…`` 仍是未知工具。
    """
    if not is_mcp_tool_name(tool_name) or CALL_DEFERRED_TOOL_NAME not in tool_map or not mcp_gateway().available:
        return None
    return McpTool(name=tool_name)
