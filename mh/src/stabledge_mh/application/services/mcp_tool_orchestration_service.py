"""Provider-neutral MCP discovery and bounded tool-call orchestration."""
from __future__ import annotations

import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.chat_completions_result import ChatCompletionsResult
from stabledge_mh.domain.models.mcp import McpRequestOptions, McpToolDefinition
from stabledge_mh.domain.models.message import Message
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.infra.mcp.streamable_http_client import StreamableHttpMcpClient
from stabledge_mh.services.mcp_server_registry import McpServerRegistry

ModelTurn = Callable[[list[Message], list[dict[str, Any]]], Awaitable[ChatCompletionsResult]]
logger = get_logger("model_hub.mcp")


class McpToolOrchestrationService:
    def __init__(
        self,
        *,
        server_registry: McpServerRegistry,
        mcp_client: StreamableHttpMcpClient,
        max_tool_calls: int,
    ) -> None:
        self._server_registry = server_registry
        self._mcp_client = mcp_client
        self._max_tool_calls = max_tool_calls

    async def run(
        self,
        *,
        options: McpRequestOptions,
        messages: list[Message],
        invoke_model: ModelTurn,
        trace_id: str,
        request_id: str,
    ) -> ChatCompletionsResult:
        if len(options.server_ids) != 1:
            raise ProviderException(
                message="exactly one MCP server is supported",
                code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
            )
        server = self._server_registry.resolve(options.server_ids[0])
        discovery_started = time.perf_counter()
        tools = await self._mcp_client.list_tools(server)
        logger.info(
            "mcp tools discovered server_id=%s tool_count=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
            server.server_id,
            len(tools),
            (time.perf_counter() - discovery_started) * 1000,
            trace_id,
            request_id,
        )
        tool_schemas, tool_names = _build_chat_tools(tools)
        current_messages = list(messages)
        total_usage: dict[str, int] = {}
        tool_call_count = 0

        for _round in range(options.max_rounds):
            result = await invoke_model(current_messages, tool_schemas)
            _merge_usage(total_usage, result.usage)
            if not result.tool_calls:
                return replace(result, usage=total_usage)

            assistant_calls: list[dict[str, Any]] = []
            tool_result_messages: list[Message] = []
            for call in result.tool_calls:
                tool_call_count += 1
                if tool_call_count > self._max_tool_calls:
                    raise ProviderException(
                        message="MCP tool call limit reached",
                        code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
                    )
                call_id, namespaced_name, arguments = _normalize_tool_call(call)
                original_name = tool_names.get(namespaced_name)
                if original_name is None:
                    raise ProviderException(
                        message=f"MCP tool is not allowed: {namespaced_name}",
                        code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
                    )
                assistant_calls.append(
                    {
                        "id": call_id,
                        "type": "function",
                        "function": {
                            "name": namespaced_name,
                            "arguments": json.dumps(arguments, ensure_ascii=False),
                        },
                    }
                )
                tool_started = time.perf_counter()
                try:
                    tool_result = await self._mcp_client.call_tool(server, original_name, arguments)
                except ProviderException:
                    logger.warning(
                        "mcp tool failed server_id=%s tool_name=%s round_index=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
                        server.server_id,
                        original_name,
                        _round + 1,
                        (time.perf_counter() - tool_started) * 1000,
                        trace_id,
                        request_id,
                    )
                    raise
                logger.info(
                    "mcp tool completed server_id=%s tool_name=%s round_index=%s is_error=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
                    server.server_id,
                    original_name,
                    _round + 1,
                    tool_result.is_error,
                    (time.perf_counter() - tool_started) * 1000,
                    trace_id,
                    request_id,
                )
                tool_result_messages.append(
                    Message(
                        role="tool",
                        content=tool_result.content,
                        tool_call_id=call_id,
                    )
                )
            current_messages.append(Message(role="assistant", content="", tool_calls=assistant_calls))
            current_messages.extend(tool_result_messages)

        raise ProviderException(
            message="MCP tool loop limit reached without final model output",
            code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
        )


def _build_chat_tools(
    tools: list[McpToolDefinition],
) -> tuple[list[dict[str, Any]], dict[str, str]]:
    schemas: list[dict[str, Any]] = []
    names: dict[str, str] = {}
    for tool in tools:
        namespaced_name = _namespaced_tool_name(tool)
        names[namespaced_name] = tool.name
        schemas.append(
            {
                "type": "function",
                "function": {
                    "name": namespaced_name,
                    "description": tool.description,
                    "parameters": tool.input_schema,
                },
            }
        )
    return schemas, names


def _namespaced_tool_name(tool: McpToolDefinition) -> str:
    return f"mcp__{tool.server_id.replace('-', '_')}__{tool.name}"


def _normalize_tool_call(call: dict[str, Any]) -> tuple[str, str, dict[str, Any]]:
    call_id = str(call.get("id") or "")
    name = str(call.get("name") or "")
    raw_arguments = call.get("arguments")
    if not call_id or not name:
        raise ProviderException(
            message="model returned malformed MCP tool call",
            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
        )
    if isinstance(raw_arguments, dict):
        return call_id, name, raw_arguments
    try:
        parsed = json.loads(str(raw_arguments or "{}"))
    except json.JSONDecodeError as exc:
        raise ProviderException(
            message="model returned invalid MCP tool arguments",
            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
        ) from exc
    if not isinstance(parsed, dict):
        raise ProviderException(
            message="model returned invalid MCP tool arguments",
            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
        )
    return call_id, name, parsed


def _merge_usage(target: dict[str, int], usage: dict[str, int]) -> None:
    for key, value in usage.items():
        target[key] = target.get(key, 0) + int(value or 0)
