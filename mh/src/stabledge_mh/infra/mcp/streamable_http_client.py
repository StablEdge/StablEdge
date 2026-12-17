"""Official MCP SDK wrapper for the Streamable HTTP transport."""
from __future__ import annotations

import asyncio
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.models.mcp import McpServerConfig, McpToolDefinition, McpToolResult


class StreamableHttpMcpClient:
    async def list_tools(self, server: McpServerConfig) -> list[McpToolDefinition]:
        try:
            result = await self._within_timeout(server, self._list_tools(server))
        except TimeoutError as exc:
            raise ProviderException(
                message=f"MCP tool discovery timed out for {server.server_id}",
                code=ErrorCodeEnum.MCP_TIMEOUT,
            ) from exc
        except ProviderException:
            raise
        except Exception as exc:
            raise ProviderException(
                message=f"MCP tool discovery failed for {server.server_id}",
                code=ErrorCodeEnum.MCP_DISCOVERY_FAILED,
            ) from exc
        return result

    async def call_tool(
        self,
        server: McpServerConfig,
        tool_name: str,
        arguments: dict[str, Any],
    ) -> McpToolResult:
        try:
            return await self._within_timeout(server, self._call_tool(server, tool_name, arguments))
        except TimeoutError as exc:
            raise ProviderException(
                message=f"MCP tool call timed out for {server.server_id}/{tool_name}",
                code=ErrorCodeEnum.MCP_TIMEOUT,
            ) from exc
        except ProviderException:
            raise
        except Exception as exc:
            raise ProviderException(
                message=f"MCP tool call failed for {server.server_id}/{tool_name}",
                code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
            ) from exc

    async def _within_timeout(self, server: McpServerConfig, operation: Any) -> Any:
        async with asyncio.timeout(server.tool_timeout_seconds):
            return await operation

    async def _list_tools(self, server: McpServerConfig) -> list[McpToolDefinition]:
        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client

        async with streamable_http_client(server.url) as (read_stream, write_stream, _):
            async with ClientSession(read_stream, write_stream) as session:
                await session.initialize()
                response = await session.list_tools()
        return [
            McpToolDefinition(
                server_id=server.server_id,
                name=str(tool.name),
                description=str(tool.description or ""),
                input_schema=dict(tool.inputSchema or {}),
            )
            for tool in response.tools
        ]

    async def _call_tool(
        self,
        server: McpServerConfig,
        tool_name: str,
        arguments: dict[str, Any],
    ) -> McpToolResult:
        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client

        async with streamable_http_client(server.url) as (read_stream, write_stream, _):
            async with ClientSession(read_stream, write_stream) as session:
                await session.initialize()
                response = await session.call_tool(tool_name, arguments=arguments)
        if response.isError:
            raise ProviderException(
                message=f"MCP tool returned an error: {server.server_id}/{tool_name}",
                code=ErrorCodeEnum.MCP_TOOL_CALL_FAILED,
            )
        content = "\n".join(_content_text(item) for item in response.content)
        return McpToolResult(content=content)


def _content_text(item: Any) -> str:
    text = getattr(item, "text", None)
    if isinstance(text, str):
        return text
    model_dump = getattr(item, "model_dump", None)
    if callable(model_dump):
        return str(model_dump())
    return str(item)
