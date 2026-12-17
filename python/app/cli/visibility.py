"""本轮能不能让模型看到本地 CLI（head 的 ``cli_index`` 与 ``tool_search`` 的 CLI 条目共用这一处判断）。

口径与 MCP 的 ``mcp_visible`` 一致：宿主可用、Agent Lite / Complex 模式；Chat、Plan、专注、Task Builder、
办公室团队都隐藏（模式判断见 :func:`app.agent.services.ability_visibility.agent_tools_hidden_for_mode`）。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.cli.gateway import cli_gateway


def cli_visible(metadata: Mapping[str, Any]) -> bool:
    """本轮能不能用本地 CLI：宿主可用，且会话模式是 Agent Lite / Complex。"""
    # 按需导入：app.cli 包保持不在模块级拉起 agent 侧依赖。
    from app.agent.services.ability_visibility import agent_tools_hidden_for_mode

    if agent_tools_hidden_for_mode(metadata):
        return False
    return cli_gateway().available
