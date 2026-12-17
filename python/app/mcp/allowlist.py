"""无人值守白名单里的 MCP 条目匹配（设计 §10.6）。

写法：``mcp:<server>/<tool>``、``mcp:<server>/*``，等价于内部名 ``mcp__<server>__<tool>`` /
``mcp__<server>__*``（后者也接受）。``<tool>`` 是规整后的工具名（与规范名里的一致）。
不锚定服务器的 ``mcp:*``、``mcp__*`` 一律无效（§10.5 硬规则 5）。

返回命中粒度而不是布尔：破坏性工具只认工具级命中，这由宿主按注解判定，sidecar 只把粒度透传过去。
"""

from __future__ import annotations

from collections.abc import Iterable

from app.mcp.constants import ALLOWLIST_MATCH_SERVER, ALLOWLIST_MATCH_TOOL, MCP_WILDCARD
from app.mcp.naming import McpAllowRule, parse_allow_rule, parse_mcp_tool_name


def _rule_of(entry: str) -> McpAllowRule | None:
    rule = parse_allow_rule(entry)
    if rule is not None:
        return rule
    parsed = parse_mcp_tool_name(entry) if isinstance(entry, str) else None
    if parsed is None:
        return None
    if MCP_WILDCARD in parsed.server or (MCP_WILDCARD in parsed.tool and parsed.tool != MCP_WILDCARD):
        return None
    return McpAllowRule(server=parsed.server, tool=parsed.tool)


def mcp_allowlist_match(tool_name: str, allowed: Iterable[str] | None) -> str:
    """*tool_name* 被白名单命中的粒度：``tool`` / ``server``；未命中或不是 MCP 工具时为空串。"""
    target = parse_mcp_tool_name(tool_name)
    if target is None:
        return ""
    best = ""
    for entry in allowed or ():
        rule = _rule_of(entry)
        if rule is None or rule.server != target.server:
            continue
        if rule.tool == target.tool:
            return ALLOWLIST_MATCH_TOOL
        if rule.is_server_wide:
            best = ALLOWLIST_MATCH_SERVER
    return best


def mcp_allowlist_entries(allowed: Iterable[object] | None) -> list[str]:
    """白名单里有效的 MCP 条目（原样保留写法），交给宿主按 ``unattended.allowlist`` 再判一次。

    宿主字段是 ``Vec<String>``：非字符串条目会让整个请求反序列化失败，这里一并滤掉。
    """
    return [entry for entry in allowed or () if isinstance(entry, str) and _rule_of(entry) is not None]


def matches_mcp_allowlist(tool_name: str, allowed: Iterable[str] | None) -> bool:
    return bool(mcp_allowlist_match(tool_name, allowed))
