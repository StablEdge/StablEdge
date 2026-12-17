"""本地能力（CLI、MCP）按会话模式对 Agent 隐藏的共用判断：``cli_visible`` 与 ``mcp_visible`` 都调它。

只有 Agent Lite / Complex 能看到；Chat、Plan、专注、Task Builder、办公室团队都隐藏。传进来的映射有两种：

- 工具执行的 metadata（``tool_node`` 组装，``tool_search`` 读它）：专注模式是 ``focus_mode`` 为真；
- 轮初 head 的计算上下文（``prepare_invocation`` 的 ``head_ctx``）：专注模式是 ``focus`` 不为 None。

轮内只拿得到 graph state 的地方（工具结果后的 reminder、非周期管线的 system 段）用 :func:`mode_metadata_from_state`
按工具 metadata 的键名取出这几项。

``chat_mode`` 先看原值：``resolve_mode`` 会把 Plan 回落成 Agent，所以 Plan 必须在规整之前判断。

被模式拦下的执行（凭名字调 ``mcp__…``、专注模式里的 cli_install / mcp_install）都回
``Error: LOCAL_ABILITY_MODE_BLOCKED: …``（:func:`mode_blocked_text`），不请求宿主、不弹卡。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.services.focus_risk import FOCUS_MODE_METADATA_KEY
from app.agent.services.mode_policy import MODE_AGENT, MODE_PLAN, resolve_mode

#: 本轮元数据 / head 上下文里的键。
TEAM_METADATA_KEY = "team"
TASK_BUILDER_METADATA_KEY = "task_builder"
CHAT_MODE_METADATA_KEY = "chat_mode"
#: head 上下文里的专注请求（``req.focus``，普通对话为 None）。
FOCUS_HEAD_CTX_KEY = "focus"
#: graph state 里的专注说明（``focus_contracts.focus_state``，普通对话为 None）。
FOCUS_STATE_KEY = "focus_system_prompt"
#: 当前会话模式不允许使用本地 CLI / MCP（五处一致：宿主 cli/codes.rs、前端 mcp/constantsErrors.ts、skills.json、docs）。
LOCAL_ABILITY_MODE_BLOCKED = "LOCAL_ABILITY_MODE_BLOCKED"
#: 专注模式下调用安装工具时回给模型的说明。
FOCUS_CLI_INSTALL_MESSAGE = "当前是专注模式，不能安装 CLI；需要安装请切换到 Agent 模式。"
FOCUS_MCP_INSTALL_MESSAGE = "当前是专注模式，不能安装 MCP 连接器；需要安装请切换到 Agent 模式。"
#: 模式不是 Agent Lite / Complex 时凭名字调 ``mcp__…``。
MCP_MODE_HIDDEN_MESSAGE = "当前会话模式不能使用 MCP 工具 {tool}（只在 Agent Lite / Complex 模式下可用），未执行。"


def agent_tools_hidden_for_mode(metadata: Mapping[str, Any]) -> bool:
    """本轮的会话模式不该让 Agent 看到本地 CLI / MCP 时为真。"""
    if metadata.get(TEAM_METADATA_KEY) or metadata.get(TASK_BUILDER_METADATA_KEY):
        return True
    if focus_mode_active(metadata):
        return True
    chat_mode = metadata.get(CHAT_MODE_METADATA_KEY)
    return chat_mode == MODE_PLAN or resolve_mode(chat_mode) != MODE_AGENT


def focus_mode_active(metadata: Mapping[str, Any]) -> bool:
    """本轮是专注对话：工具 metadata 的 ``focus_mode`` 为真，或 head 上下文的 ``focus`` 不为 None。"""
    return bool(metadata.get(FOCUS_MODE_METADATA_KEY)) or metadata.get(FOCUS_HEAD_CTX_KEY) is not None


def mode_blocked_text(message: str) -> str:
    """被会话模式拦下时回给模型的文本：``Error: LOCAL_ABILITY_MODE_BLOCKED: <说明>``。"""
    return f"Error: {LOCAL_ABILITY_MODE_BLOCKED}: {message}"


def mcp_mode_blocked_text(tool_name: str) -> str:
    """凭名字调 ``mcp__…`` 被会话模式拦下时的文本。"""
    return mode_blocked_text(MCP_MODE_HIDDEN_MESSAGE.format(tool=tool_name))


def mode_metadata_from_state(state: Mapping[str, Any]) -> dict[str, Any]:
    """graph state 里与模式判断有关的字段，键名与 ``tool_node`` 组装的工具 metadata 一致。"""
    return {
        CHAT_MODE_METADATA_KEY: state.get(CHAT_MODE_METADATA_KEY),
        TEAM_METADATA_KEY: state.get(TEAM_METADATA_KEY),
        TASK_BUILDER_METADATA_KEY: state.get(TASK_BUILDER_METADATA_KEY),
        FOCUS_MODE_METADATA_KEY: state.get(FOCUS_STATE_KEY) is not None,
    }
