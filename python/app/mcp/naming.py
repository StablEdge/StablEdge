"""MCP 工具规范名 ``mcp__<server>__<tool>`` 的识别与拆分（设计 §12.2）。

规整与哈希截断由宿主完成，sidecar 只按前缀识别、按第一个分隔符拆出服务器名：
规整后的服务器名不含 ``__`` 以外的特殊字符，宿主保证服务器名本身不含 ``__``。
"""

from __future__ import annotations

from typing import NamedTuple

from app.mcp.constants import (
    MCP_ALLOWLIST_PATH_SEPARATOR,
    MCP_ALLOWLIST_PREFIX,
    MCP_NAME_SEPARATOR,
    MCP_TOOL_NAME_MAX_CHARS,
    MCP_TOOL_PREFIX,
    MCP_WILDCARD,
)


class McpToolName(NamedTuple):
    server: str
    tool: str


def is_mcp_tool_name(name: object) -> bool:
    """是不是一个格式合法的 MCP 规范名（只看形状，不保证宿主里存在）。"""
    return isinstance(name, str) and parse_mcp_tool_name(name) is not None


def parse_mcp_tool_name(name: str) -> McpToolName | None:
    if not name.startswith(MCP_TOOL_PREFIX) or len(name) > MCP_TOOL_NAME_MAX_CHARS:
        return None
    rest = name[len(MCP_TOOL_PREFIX) :]
    server, sep, tool = rest.partition(MCP_NAME_SEPARATOR)
    if not sep or not server or not tool:
        return None
    return McpToolName(server=server, tool=tool)


def mcp_tool_name(server: str, tool: str) -> str:
    return f"{MCP_TOOL_PREFIX}{server}{MCP_NAME_SEPARATOR}{tool}"


class McpAllowRule(NamedTuple):
    server: str
    #: 具体工具名；``*`` 表示该服务器全部工具。
    tool: str

    @property
    def is_server_wide(self) -> bool:
        return self.tool == MCP_WILDCARD


def parse_allow_rule(entry: str) -> McpAllowRule | None:
    """解析白名单条目 ``mcp:<server>/<tool>`` / ``mcp:<server>/*``；``mcp:*`` 之类不锚定服务器的写法无效。"""
    if not isinstance(entry, str) or not entry.startswith(MCP_ALLOWLIST_PREFIX):
        return None
    server, sep, tool = entry[len(MCP_ALLOWLIST_PREFIX) :].partition(MCP_ALLOWLIST_PATH_SEPARATOR)
    server, tool = server.strip(), tool.strip()
    if not sep or not server or not tool or server == MCP_WILDCARD or MCP_WILDCARD in server:
        return None
    if MCP_WILDCARD in tool and tool != MCP_WILDCARD:
        return None
    return McpAllowRule(server=server, tool=tool)
