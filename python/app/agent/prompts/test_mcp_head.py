"""MCP 服务器索引在提示词里的两个落点：head 的 mcp 键与非周期管线的 system 末尾段。"""

from __future__ import annotations

import unittest
from typing import Any

from app.agent.prompts.definition import decide_head, value_fingerprint
from app.agent.prompts.definition_keys import HEAD_KEYS, HEAD_MCP
from app.agent.prompts.definition_providers import TURN_START, compute_values
from app.agent.prompts.mcp_head import MCP_HEAD_PROVIDER, mcp_system_section
from app.agent.services import mcp_adapter
from app.mcp.constants import ROUTE_MCP_INDEX
from app.mcp.gateway import McpGateway
from app.mcp.index_prompt import MCP_USAGE_NOTE
from app.runtime.context import current_thread_id
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME

#: 契约只保证 {name, description}；fs 条多带了可选的 scope 与宿主未来可能加的未知字段。
_SERVERS = {
    "servers": [
        {"name": "github", "description": "GitHub 仓库"},
        {"name": "fs", "description": "文件", "scope": "user", "health": "ok", "tools_count": 3},
    ],
    "generation": 7,
}


def _host(index: Any) -> McpGateway:
    async def _post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        assert route == ROUTE_MCP_INDEX
        return index

    return McpGateway(post=_post)


class McpHeadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.addCleanup(mcp_adapter.set_gateway_for_tests, None)
        token = current_thread_id.set("t1")
        self.addCleanup(current_thread_id.reset, token)

    async def head_values(self) -> dict[str, Any]:
        return await compute_values((MCP_HEAD_PROVIDER,), TURN_START, {})

    def test_key_is_registered_after_cicd(self) -> None:
        self.assertEqual(HEAD_KEYS[HEAD_KEYS.index("cicd") + 1], HEAD_MCP)

    async def test_value_is_note_plus_sorted_index_and_stable(self) -> None:
        mcp_adapter.set_gateway_for_tests(_host(_SERVERS))
        value = (await self.head_values())[HEAD_MCP]
        self.assertTrue(value.startswith(MCP_USAGE_NOTE))
        self.assertTrue(value.endswith("- fs: 文件\n- github: GitHub 仓库"))
        head = decide_head({HEAD_MCP: value}, {HEAD_MCP: value_fingerprint(value)})
        self.assertEqual(head.entries, {})

    async def test_host_unavailable_does_not_emit_the_key(self) -> None:
        mcp_adapter.set_gateway_for_tests(McpGateway("http://127.0.0.1:0"))
        self.assertEqual(await self.head_values(), {})

    async def test_never_had_servers_means_no_key(self) -> None:
        mcp_adapter.set_gateway_for_tests(_host({"servers": []}))
        values = await self.head_values()
        self.assertEqual(decide_head(values, {}).entries, {})

    async def test_servers_gone_writes_a_clear(self) -> None:
        mcp_adapter.set_gateway_for_tests(_host({"servers": []}))
        values = await self.head_values()
        head = decide_head(values, {HEAD_MCP: "fp"})
        self.assertEqual(head.entries, {HEAD_MCP: None})

    async def test_non_cycle_system_section(self) -> None:
        mcp_adapter.set_gateway_for_tests(_host(_SERVERS))
        tools = [CALL_DEFERRED_TOOL_NAME, "pdf_read"]
        section = await mcp_system_section({"chat_mode": "agent"}, tools)
        self.assertTrue(section.startswith("\n\n## External MCP servers\n" + MCP_USAGE_NOTE))
        self.assertEqual(await mcp_system_section({"chat_mode": "chat"}, tools), "")
        self.assertEqual(await mcp_system_section({"chat_mode": "agent"}, ["pdf_read"]), "")
        self.assertEqual(await mcp_system_section({"chat_mode": "agent", "team": {"lead": {}}}, tools), "")

    async def test_non_cycle_section_is_empty_without_servers_or_host(self) -> None:
        mcp_adapter.set_gateway_for_tests(_host({"servers": []}))
        self.assertEqual(await mcp_system_section({"chat_mode": "agent"}, [CALL_DEFERRED_TOOL_NAME]), "")
        mcp_adapter.set_gateway_for_tests(McpGateway("http://127.0.0.1:0"))
        self.assertEqual(await mcp_system_section({"chat_mode": "agent"}, [CALL_DEFERRED_TOOL_NAME]), "")


if __name__ == "__main__":
    unittest.main()
