"""弹安装审批卡并等用户选择（mcp_install 与 cli_install 共用）。

- 卡片 payload 放在 ``tool_input`` 里（kind=``ability_install``），不改 SSE 帧结构与生成类型；
- 只有「批准一次」和「拒绝」：不进「本次始终允许」也不进「本轮全部允许」，限时类别为 install；
- 无人值守不在这里处理：调用方在发请求之前就自行拒绝；
- 弹卡前写上宿主判定的发起方（``session_origin``，外部任务会话才有；与 Skill 安装卡同一套，
  见 :mod:`app.issues_gate.session_origin`）。宿主说 Free 不标，其余包括问不到都标。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.eventbus.constants import SUBAGENT_CARD_KEYS
from app.agent.services.card_timeouts import CARD_CATEGORY_INSTALL
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.install_approval.constants import (
    APPROVAL_KIND_ABILITY_INSTALL,
    APPROVAL_SCOPE_SINGLE_CALL,
    EVENT_KEY_APPROVAL_SCOPE,
    KEY_KIND,
)
from app.issues_gate.session_origin import with_session_origin


def approval_id_for(thread_id: str, tool_name: str, call_id: str) -> str:
    """与内置工具同格式 ``{thread_id}:{tool}:{call_id}``：前缀是审批作用域。"""
    return f"{thread_id}:{tool_name}:{call_id}"


def event_extra_for(metadata: Mapping[str, Any]) -> dict[str, Any]:
    extra: dict[str, Any] = {
        KEY_KIND: APPROVAL_KIND_ABILITY_INSTALL,
        EVENT_KEY_APPROVAL_SCOPE: APPROVAL_SCOPE_SINGLE_CALL,
    }
    extra.update({key: metadata[key] for key in SUBAGENT_CARD_KEYS if metadata.get(key)})
    return extra


async def ask_install_approval(
    *,
    tool_name: str,
    payload: dict[str, Any],
    approval_id: str,
    metadata: Mapping[str, Any],
    config: Any,
    timeout_seconds: float,
) -> ApprovalOutcome:
    """弹卡并等待；返回 approved / rejected / timeout。"""
    payload = await with_session_origin(tool_name, payload, payload)
    return await permission_manager.request_approval_outcome(
        approval_id=approval_id,
        tool_name=tool_name,
        tool_input=payload,
        config=config,
        event_extra=event_extra_for(metadata),
        timeout_seconds=timeout_seconds,
        allow_session_wide=False,
        session_key=tool_name,
        turn_wide_allowed=False,
        timeout_category=CARD_CATEGORY_INSTALL,
    )
