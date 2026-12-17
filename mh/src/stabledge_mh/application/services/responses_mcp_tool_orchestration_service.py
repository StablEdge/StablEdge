"""Responses-specific MCP function-call orchestration.

The Responses API has a distinct tool-result protocol from Chat Completions:
the next model turn receives ``function_call_output`` input items and refers to
the immediately preceding upstream response through ``previous_response_id``.
"""
from __future__ import annotations

import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import replace
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.mcp import McpRequestOptions, McpToolDefinition
from stabledge_mh.domain.models.openai_responses_result import OpenAIResponsesResult
from stabledge_mh.domain.models.openai_responses_stream_result import OpenAIResponsesStreamResult
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.infra.mcp.streamable_http_client import StreamableHttpMcpClient
from stabledge_mh.services.mcp_server_registry import McpServerRegistry

ResponsesModelTurn = Callable[..., Awaitable[OpenAIResponsesResult]]
ResponsesStreamModelTurn = Callable[..., Awaitable[OpenAIResponsesStreamResult]]
UsageRecorder = Callable[[dict[str, int]], Awaitable[None]]

logger = get_logger("model_hub.responses_mcp")

MCP_CONTINUATION_PREVIOUS_RESPONSE_ID = "previous_response_id"
MCP_CONTINUATION_FULL_INPUT_HISTORY = "full_input_history"


class ResponsesMcpToolOrchestrationService:
    """Discover platform MCP tools and complete bounded Responses tool loops."""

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
        input_payload: str | list[dict[str, Any]],
        instructions: str | None,
        previous_response_id: str | None,
        invoke_model: ResponsesModelTurn,
        trace_id: str,
        request_id: str,
        continuation_mode: str = MCP_CONTINUATION_PREVIOUS_RESPONSE_ID,
    ) -> OpenAIResponsesResult:
        """Run Responses ``function_call`` → MCP → ``function_call_output`` turns."""
        if len(options.server_ids) != 1:
            raise ProviderException(
                message="exactly one MCP server is supported",
                code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
            )

        server = self._server_registry.resolve(options.server_ids[0])
        discovery_started = time.perf_counter()
        tools = await self._mcp_client.list_tools(server)
        logger.info(
            "responses mcp tools discovered server_id=%s tool_count=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
            server.server_id,
            len(tools),
            (time.perf_counter() - discovery_started) * 1000,
            trace_id,
            request_id,
        )
        tool_schemas, tool_names = _build_responses_tools(tools)
        _validate_continuation_mode(continuation_mode)
        current_input = input_payload
        history = _initial_input_history(input_payload)
        current_previous_response_id = previous_response_id
        total_usage: dict[str, int] = {}
        tool_call_count = 0

        for round_index in range(options.max_rounds):
            result = await invoke_model(
                input_payload=current_input,
                instructions=instructions,
                previous_response_id=current_previous_response_id,
                tools=tool_schemas,
                tool_choice="auto",
            )
            _merge_usage(total_usage, result.usage)
            if not result.tool_calls:
                return replace(result, usage=total_usage)

            if (
                continuation_mode == MCP_CONTINUATION_PREVIOUS_RESPONSE_ID
                and not result.response_id
            ):
                raise ProviderException(
                    message="Responses tool call result is missing response id",
                    code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                )

            outputs: list[dict[str, str]] = []
            function_calls: list[dict[str, str]] = []
            for raw_call in result.tool_calls:
                tool_call_count += 1
                if tool_call_count > self._max_tool_calls:
                    raise ProviderException(
                        message="MCP tool call limit reached",
                        code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
                    )
                call_id, namespaced_name, arguments = _normalize_tool_call(raw_call)
                original_name = tool_names.get(namespaced_name)
                if original_name is None:
                    raise ProviderException(
                        message=f"MCP tool is not allowed: {namespaced_name}",
                        code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
                    )
                tool_started = time.perf_counter()
                try:
                    tool_result = await self._mcp_client.call_tool(
                        server, original_name, arguments
                    )
                except ProviderException:
                    logger.warning(
                        "responses mcp tool failed server_id=%s tool_name=%s round_index=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
                        server.server_id,
                        original_name,
                        round_index + 1,
                        (time.perf_counter() - tool_started) * 1000,
                        trace_id,
                        request_id,
                    )
                    raise
                logger.info(
                    "responses mcp tool completed server_id=%s tool_name=%s round_index=%s is_error=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
                    server.server_id,
                    original_name,
                    round_index + 1,
                    tool_result.is_error,
                    (time.perf_counter() - tool_started) * 1000,
                    trace_id,
                    request_id,
                )
                outputs.append(
                    {
                        "type": "function_call_output",
                        "call_id": call_id,
                        "output": tool_result.content,
                    }
                )
                function_calls.append(
                    {
                        "type": "function_call",
                        "call_id": call_id,
                        "name": namespaced_name,
                        "arguments": _serialize_tool_arguments(arguments),
                    }
                )

            if continuation_mode == MCP_CONTINUATION_FULL_INPUT_HISTORY:
                history.extend(function_calls)
                history.extend(outputs)
                current_input = history
                current_previous_response_id = None
            else:
                current_input = outputs
                current_previous_response_id = result.response_id

        raise ProviderException(
            message="MCP tool loop limit reached without final model output",
            code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
        )

    async def run_stream(
        self,
        *,
        options: McpRequestOptions,
        input_payload: str | list[dict[str, Any]],
        instructions: str | None,
        previous_response_id: str | None,
        invoke_model_stream: ResponsesStreamModelTurn,
        record_usage: UsageRecorder,
        trace_id: str,
        request_id: str,
        continuation_mode: str = MCP_CONTINUATION_PREVIOUS_RESPONSE_ID,
    ) -> OpenAIResponsesStreamResult:
        """Run a bounded MCP loop while emitting only the final Responses turn.

        Each upstream turn is consumed completely before it is exposed. This is
        deliberate: a provider may emit text before it decides to request a
        function. Buffering prevents that provisional text from leaking as a
        final answer when the turn actually requires tool execution.
        """
        if len(options.server_ids) != 1:
            raise ProviderException(
                message="exactly one MCP server is supported",
                code=ErrorCodeEnum.MCP_SERVER_NOT_CONFIGURED,
            )
        server = self._server_registry.resolve(options.server_ids[0])
        discovery_started = time.perf_counter()
        tools = await self._mcp_client.list_tools(server)
        tool_schemas, tool_names = _build_responses_tools(tools)
        logger.info(
            "responses stream mcp tools discovered server_id=%s tool_count=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
            server.server_id,
            len(tools),
            (time.perf_counter() - discovery_started) * 1000,
            trace_id,
            request_id,
        )

        aggregate_usage: dict[str, int] = {}
        metadata: dict[str, Any] = {"response_id": None, "status": "in_progress"}
        _validate_continuation_mode(continuation_mode)

        async def _iterate() -> Any:
            current_input = input_payload
            history = _initial_input_history(input_payload)
            current_previous_response_id = previous_response_id
            tool_call_count = 0
            yield json.dumps(
                {"type": "mcp.discovery", "server_id": server.server_id, "tool_count": len(tools)},
                ensure_ascii=False,
            )

            for round_index in range(options.max_rounds):
                upstream = await invoke_model_stream(
                    input_payload=current_input,
                    instructions=instructions,
                    previous_response_id=current_previous_response_id,
                    tools=tool_schemas,
                    tool_choice="auto",
                )
                buffered_events: list[dict[str, Any]] = []
                tool_calls: dict[str, dict[str, Any]] = {}
                response_id = upstream.metadata.get("response_id")
                response_status = upstream.metadata.get("status")

                async for payload in upstream.events:
                    event = _parse_event(payload)
                    if event is None:
                        continue
                    buffered_events.append(event)
                    _collect_stream_tool_call(event, tool_calls)
                    completed_response = _completed_response(event)
                    if completed_response is not None:
                        response_id = completed_response.get("id") or response_id
                        response_status = completed_response.get("status") or response_status
                        _collect_response_tool_calls(completed_response, tool_calls)

                round_usage = dict(upstream.usage)
                _merge_usage(aggregate_usage, round_usage)
                await record_usage(round_usage)

                if not tool_calls:
                    metadata["response_id"] = response_id
                    metadata["status"] = response_status or "completed"
                    for event in buffered_events:
                        _rewrite_completed_usage(event, aggregate_usage)
                        yield json.dumps(event, ensure_ascii=False)
                    return

                if (
                    continuation_mode == MCP_CONTINUATION_PREVIOUS_RESPONSE_ID
                    and not response_id
                ):
                    raise ProviderException(
                        message="Responses tool call result is missing response id",
                        code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                    )

                outputs: list[dict[str, str]] = []
                function_calls: list[dict[str, str]] = []
                for raw_call in tool_calls.values():
                    tool_call_count += 1
                    if tool_call_count > self._max_tool_calls:
                        raise ProviderException(
                            message="MCP tool call limit reached",
                            code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
                        )
                    call_id, namespaced_name, arguments = _normalize_tool_call(raw_call)
                    original_name = tool_names.get(namespaced_name)
                    if original_name is None:
                        raise ProviderException(
                            message=f"MCP tool is not allowed: {namespaced_name}",
                            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
                        )
                    yield json.dumps(
                        {
                            "type": "mcp.tool_call",
                            "server_id": server.server_id,
                            "tool_name": original_name,
                            "round_index": round_index + 1,
                        },
                        ensure_ascii=False,
                    )
                    tool_started = time.perf_counter()
                    tool_result = await self._mcp_client.call_tool(
                        server, original_name, arguments
                    )
                    logger.info(
                        "responses stream mcp tool completed server_id=%s tool_name=%s round_index=%s is_error=%s elapsed_ms=%.2f trace_id=%s request_id=%s",
                        server.server_id,
                        original_name,
                        round_index + 1,
                        tool_result.is_error,
                        (time.perf_counter() - tool_started) * 1000,
                        trace_id,
                        request_id,
                    )
                    yield json.dumps(
                        {
                            "type": "mcp.tool_result",
                            "server_id": server.server_id,
                            "tool_name": original_name,
                            "round_index": round_index + 1,
                            "is_error": tool_result.is_error,
                        },
                        ensure_ascii=False,
                    )
                    outputs.append(
                        {
                            "type": "function_call_output",
                            "call_id": call_id,
                            "output": tool_result.content,
                        }
                    )
                    function_calls.append(
                        {
                            "type": "function_call",
                            "call_id": call_id,
                            "name": namespaced_name,
                            "arguments": _serialize_tool_arguments(arguments),
                        }
                    )

                if continuation_mode == MCP_CONTINUATION_FULL_INPUT_HISTORY:
                    history.extend(function_calls)
                    history.extend(outputs)
                    current_input = history
                    current_previous_response_id = None
                else:
                    current_input = outputs
                    current_previous_response_id = str(response_id)

            raise ProviderException(
                message="MCP tool loop limit reached without final model output",
                code=ErrorCodeEnum.MCP_TOOL_LOOP_LIMIT,
            )

        return OpenAIResponsesStreamResult(
            events=_iterate(),
            provider="",
            model="",
            usage=aggregate_usage,
            metadata=metadata,
        )


def _build_responses_tools(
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
                "name": namespaced_name,
                "description": tool.description,
                "parameters": tool.input_schema,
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
        arguments = json.loads(str(raw_arguments or "{}"))
    except json.JSONDecodeError as exc:
        raise ProviderException(
            message="model returned invalid MCP tool arguments",
            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
        ) from exc
    if not isinstance(arguments, dict):
        raise ProviderException(
            message="model returned invalid MCP tool arguments",
            code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
        )
    return call_id, name, arguments


def _initial_input_history(input_payload: str | list[dict[str, Any]]) -> list[dict[str, Any]]:
    if isinstance(input_payload, str):
        return [{"role": "user", "content": input_payload}]
    return [dict(item) for item in input_payload]


def _serialize_tool_arguments(arguments: dict[str, Any]) -> str:
    return json.dumps(arguments, ensure_ascii=False, separators=(",", ":"))


def _validate_continuation_mode(continuation_mode: str) -> None:
    if continuation_mode not in {
        MCP_CONTINUATION_PREVIOUS_RESPONSE_ID,
        MCP_CONTINUATION_FULL_INPUT_HISTORY,
    }:
        raise ProviderException(
            message=f"unsupported Responses MCP continuation mode: {continuation_mode}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )


def _merge_usage(target: dict[str, int], usage: dict[str, int]) -> None:
    for key, value in usage.items():
        target[key] = target.get(key, 0) + int(value or 0)


def _parse_event(payload: str) -> dict[str, Any] | None:
    try:
        parsed = json.loads(payload)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, dict) else None


def _collect_stream_tool_call(event: dict[str, Any], target: dict[str, dict[str, Any]]) -> None:
    if event.get("type") != "response.function_call_arguments.done":
        return
    call_id = event.get("call_id")
    name = event.get("name")
    if call_id is None or name is None:
        return
    target[str(call_id)] = {
        "id": str(call_id),
        "name": str(name),
        "arguments": event.get("arguments") or "{}",
    }


def _completed_response(event: dict[str, Any]) -> dict[str, Any] | None:
    if event.get("type") != "response.completed":
        return None
    response = event.get("response")
    return response if isinstance(response, dict) else None


def _collect_response_tool_calls(
    response: dict[str, Any], target: dict[str, dict[str, Any]]
) -> None:
    output = response.get("output")
    if not isinstance(output, list):
        return
    for item in output:
        if not isinstance(item, dict) or item.get("type") != "function_call":
            continue
        call_id = item.get("call_id")
        name = item.get("name")
        if call_id is None or name is None:
            continue
        target[str(call_id)] = {
            "id": str(call_id),
            "name": str(name),
            "arguments": item.get("arguments") or "{}",
        }


def _rewrite_completed_usage(event: dict[str, Any], usage: dict[str, int]) -> None:
    response = _completed_response(event)
    if response is not None:
        response["usage"] = dict(usage)
