"""Provider-independent Model Context Protocol data transfer objects."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class McpServerConfig:
    server_id: str
    url: str
    tool_timeout_seconds: int


@dataclass(frozen=True, slots=True)
class McpRequestOptions:
    server_ids: tuple[str, ...]
    max_rounds: int


@dataclass(frozen=True, slots=True)
class McpToolDefinition:
    server_id: str
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass(frozen=True, slots=True)
class McpToolCall:
    call_id: str
    namespaced_name: str
    arguments: dict[str, Any]


@dataclass(frozen=True, slots=True)
class McpToolResult:
    content: str
    is_error: bool = False
