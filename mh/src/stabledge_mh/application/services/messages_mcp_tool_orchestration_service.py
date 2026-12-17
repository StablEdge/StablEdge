"""Anthropic Messages-specific bounded platform MCP orchestration."""
from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any, AsyncIterator

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.mcp import McpRequestOptions, McpToolDefinition
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.messages_stream_result import MessagesStreamResult
from stabledge_mh.infra.mcp.streamable_http_client import StreamableHttpMcpClient
from stabledge_mh.services.mcp_server_registry import McpServerRegistry

MessagesModelTurn = Callable[[list[dict[str, Any]], list[dict[str, Any]]], Awaitable[MessagesResult]]
MessagesStreamModelTurn = Callable[
    [list[dict[str, Any]], list[dict[str, Any]]], Awaitable[MessagesStreamResult]
]
UsageRecorder = Callable[[dict[str, int]], Awaitable[None]]


class MessagesMcpToolOrchestrationService:
    def __init__(self, *, server_registry: McpServerRegistry, mcp_client: StreamableHttpMcpClient, max_tool_calls: int) -> None:
        self._server_registry = server_registry
        self._mcp_client = mcp_client
        self._max_tool_calls = max_tool_calls

    async def run(self, *, options: McpRequestOptions, messages: list[dict[str, Any]], invoke_model: MessagesModelTurn, record_usage: UsageRecorder, trace_id: str, request_id: str) -> MessagesResult:
        if len(options.server_ids) != 1:
            raise ProviderException(message="exactly one MCP server is supported", code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED)
        server = self._server_registry.resolve(options.server_ids[0])
        tools, tool_definitions = _anthropic_tools(
            await self._mcp_client.list_tools(server)
        )
        current = list(messages)
        aggregate: dict[str, int] = {}
        calls = 0
        for _ in range(options.max_rounds):
            result = await invoke_model(current, tools)
            _merge_usage(aggregate, result.usage)
            await record_usage(dict(result.usage))
            if result.stop_reason != "tool_use":
                return replace(result, usage=aggregate)
            blocks = [block for block in result.content if block.get("type") == "tool_use"]
            if not blocks:
                raise ProviderException(message="model returned tool_use without executable tool block", code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED)
            results: list[dict[str, Any]] = []
            for block in blocks:
                calls += 1
                tool_id, tool_name, arguments = str(block.get("id") or ""), str(block.get("name") or ""), block.get("input")
                if (
                    not tool_id
                    or tool_name not in tool_definitions
                    or not isinstance(arguments, dict)
                ):
                    raise ProviderException(message="model returned malformed MCP tool call", code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED)
                if calls > self._max_tool_calls:
                    raise ProviderException(message="MCP tool call limit reached", code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT)
                tool_definition = tool_definitions[tool_name]
                if not _arguments_match_schema(arguments, tool_definition.input_schema):
                    raise ProviderException(
                        message=f"MCP tool arguments do not match input schema: {tool_name}",
                        code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
                    )
                output = await self._mcp_client.call_tool(
                    server, tool_definition.name, arguments
                )
                results.append({"type": "tool_result", "tool_use_id": tool_id, "content": output.content, "is_error": output.is_error})
            current.append({"role": "assistant", "content": result.content})
            current.append({"role": "user", "content": results})
        raise ProviderException(message="MCP tool loop limit reached without final model output", code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT)

    async def run_stream(
        self,
        *,
        options: McpRequestOptions,
        messages: list[dict[str, Any]],
        invoke_model_stream: MessagesStreamModelTurn,
        record_usage: UsageRecorder,
        trace_id: str,
        request_id: str,
    ) -> MessagesStreamResult:
        """Resolve native Anthropic tool-use turns before exposing final SSE.

        A streamed Anthropic response can emit provisional text before its
        terminal ``tool_use`` decision.  Buffering each upstream turn prevents
        those provisional blocks and native tool-use events from being exposed
        as the final client response.
        """
        if len(options.server_ids) != 1:
            raise ProviderException(
                message="exactly one MCP server is supported",
                code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
            )
        server = self._server_registry.resolve(options.server_ids[0])
        tools, tool_definitions = _anthropic_tools(
            await self._mcp_client.list_tools(server)
        )
        aggregate: dict[str, int] = {}
        metadata: dict[str, Any] = {"message_id": None, "status": "in_progress"}

        async def _iterate() -> AsyncIterator[str]:
            current = list(messages)
            calls = 0
            for _ in range(options.max_rounds):
                upstream = await invoke_model_stream(current, tools)
                buffered_events: list[str] = []
                tool_blocks: dict[int, dict[str, Any]] = {}

                async for payload in upstream.events:
                    event = _parse_event(payload)
                    if event is None:
                        continue
                    buffered_events.append(payload)
                    _collect_stream_tool_block(event, tool_blocks)

                round_usage = dict(upstream.usage)
                _merge_usage(aggregate, round_usage)
                await record_usage(round_usage)
                metadata.update(upstream.metadata)
                blocks = _finalize_stream_tool_blocks(tool_blocks)

                if not blocks:
                    metadata["status"] = metadata.get("status") or "completed"
                    for payload in buffered_events:
                        yield payload
                    return

                results: list[dict[str, Any]] = []
                for block in blocks:
                    calls += 1
                    tool_id = str(block.get("id") or "")
                    tool_name = str(block.get("name") or "")
                    arguments = block.get("input")
                    if (
                        not tool_id
                        or tool_name not in tool_definitions
                        or not isinstance(arguments, dict)
                    ):
                        raise ProviderException(
                            message="model returned malformed MCP tool call",
                            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
                        )
                    if calls > self._max_tool_calls:
                        raise ProviderException(
                            message="MCP tool call limit reached",
                            code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
                        )
                    tool_definition = tool_definitions[tool_name]
                    if not _arguments_match_schema(
                        arguments, tool_definition.input_schema
                    ):
                        raise ProviderException(
                            message=(
                                "MCP tool arguments do not match input schema: "
                                f"{tool_name}"
                            ),
                            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
                        )
                    output = await self._mcp_client.call_tool(
                        server, tool_definition.name, arguments
                    )
                    results.append(
                        {
                            "type": "tool_result",
                            "tool_use_id": tool_id,
                            "content": output.content,
                            "is_error": output.is_error,
                        }
                    )
                current.append({"role": "assistant", "content": blocks})
                current.append({"role": "user", "content": results})

            raise ProviderException(
                message="MCP tool loop limit reached without final model output",
                code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
            )

        return MessagesStreamResult(
            events=_iterate(),
            provider="",
            model="",
            usage=aggregate,
            metadata=metadata,
        )


def _anthropic_tools(
    definitions: list[McpToolDefinition],
) -> tuple[list[dict[str, Any]], dict[str, McpToolDefinition]]:
    definitions_by_name: dict[str, McpToolDefinition] = {}
    tools: list[dict[str, Any]] = []
    for tool in definitions:
        name = f"mcp__{tool.server_id.replace('-', '_')}__{tool.name}"
        definitions_by_name[name] = tool
        tools.append({"name": name, "description": tool.description, "input_schema": tool.input_schema})
    return tools, definitions_by_name


def _arguments_match_schema(arguments: dict[str, Any], schema: dict[str, Any]) -> bool:
    if schema.get("type") not in {None, "object"}:
        return False
    required = schema.get("required")
    if isinstance(required, list) and any(key not in arguments for key in required):
        return False
    properties = schema.get("properties")
    if not isinstance(properties, dict):
        properties = {}
    if schema.get("additionalProperties") is False and any(
        key not in properties for key in arguments
    ):
        return False
    return all(
        key not in properties or _value_matches_schema(value, properties[key])
        for key, value in arguments.items()
    )


def _value_matches_schema(value: Any, schema: Any) -> bool:
    if not isinstance(schema, dict):
        return True
    expected = schema.get("type")
    if isinstance(expected, list):
        return any(_value_matches_schema(value, {**schema, "type": item}) for item in expected)
    if expected == "string":
        return isinstance(value, str)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    if expected == "array":
        return isinstance(value, list)
    if expected == "object":
        return isinstance(value, dict)
    if expected == "null":
        return value is None
    return True


def _merge_usage(target: dict[str, int], usage: dict[str, int]) -> None:
    for key, value in usage.items():
        target[key] = target.get(key, 0) + int(value or 0)


def _parse_event(payload: str) -> dict[str, Any] | None:
    try:
        parsed = json.loads(payload)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _collect_stream_tool_block(event: dict[str, Any], target: dict[int, dict[str, Any]]) -> None:
    event_type = event.get("type")
    if event_type == "content_block_start":
        index = event.get("index")
        block = event.get("content_block")
        if isinstance(index, int) and isinstance(block, dict) and block.get("type") == "tool_use":
            target[index] = dict(block)
        return
    if event_type != "content_block_delta":
        return
    index = event.get("index")
    delta = event.get("delta")
    block = target.get(index) if isinstance(index, int) else None
    if not isinstance(block, dict) or not isinstance(delta, dict):
        return
    if delta.get("type") != "input_json_delta":
        return
    partial_json = delta.get("partial_json")
    if isinstance(partial_json, str):
        block["_partial_json"] = str(block.get("_partial_json") or "") + partial_json


def _finalize_stream_tool_blocks(blocks: dict[int, dict[str, Any]]) -> list[dict[str, Any]]:
    finalized: list[dict[str, Any]] = []
    for _, block in sorted(blocks.items()):
        partial_json = block.pop("_partial_json", None)
        if isinstance(partial_json, str) and partial_json:
            try:
                parsed = json.loads(partial_json)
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
            block["input"] = parsed
        finalized.append(block)
    return finalized
