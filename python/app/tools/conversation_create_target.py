"""`conversation(action="create")` 指定目标项目时，确认卡之前的目标解析。

用户在确认卡上要看清「新对话建在哪」：模型传的可能是项目名、uuid 或
``CREATE_WORKSPACE_GLOBAL``，卡上必须写出真实项目名（或「全局」），并标出和来源项目不同。
解析只在 Host 做（`/secure/peer/create/target`，当前账号的项目登记），这里只转发并把结果
摆进卡片参数；找不到 / 重名时直接把 Host 的错误（含候选列表）作为工具回执交给模型，
不弹卡——让用户批一个注定失败的调用没有意义。真正新建时 Host 还会再解析一次。

不指定 ``workspace`` 时目标部分什么都不做。模型部分见 `conversation_create_model`；
[`create_card`] 把两者串起来。``is_conversation_create`` / ``create_card_edits`` 在此转出，
确认门只需从这一个模块导入。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.config import config
from app.security_proxy import RustSecurityProxy
from app.tools.conversation_constants import (
    APPROVAL_CROSS_PROJECT,
    APPROVAL_SOURCE_NAME,
    APPROVAL_TARGET_GLOBAL,
    APPROVAL_TARGET_NAME,
    PEER_GATEWAY_FAILED,
    is_conversation_create,
)
from app.tools.conversation_create_model import create_card_edits, create_model_card, create_model_edit

__all__ = [
    "create_card",
    "create_card_edits",
    "create_model_edit",
    "create_target_card",
    "is_conversation_create",
    "requested_workspace",
]


def requested_workspace(args: Mapping[str, Any]) -> str:
    """模型传入的目标项目；未传或空白返回空串（沿用发起对话的项目）。"""
    return str(args.get("workspace") or "").strip()


def _name(value: Any) -> str:
    return value if isinstance(value, str) else ""


async def create_target_card(card: Any, thread_id: str, enabled: bool) -> tuple[Any, str]:
    """返回 ``(确认卡参数, 阻断回执)``；阻断回执非空时不弹卡、直接把它交给模型。

    ``card`` 是确认卡参数（工具参数 + ``action_name``），目标项目从它的 ``workspace`` 读。
    ``enabled`` 为假（不是需要确认的 create）或没指定 ``workspace`` 时原样返回 ``card``。
    """
    workspace = requested_workspace(card) if enabled and isinstance(card, Mapping) else ""
    if not workspace:
        return card, ""
    try:
        result = await RustSecurityProxy(config.rust_security_url).peer_create_target(
            {"from_thread_id": thread_id, "workspace": workspace}
        )
    except Exception as error:  # noqa: BLE001 -- 网关故障以错误码回给模型
        return card, json.dumps({"ok": False, "error": {"code": PEER_GATEWAY_FAILED, "message": str(error)}})
    if not result.get("ok"):
        return card, json.dumps(result, ensure_ascii=False)
    return {
        **card,
        APPROVAL_TARGET_NAME: _name(result.get("workspace_name")),
        APPROVAL_TARGET_GLOBAL: result.get("workspace_uuid") is None,
        APPROVAL_SOURCE_NAME: _name(result.get("source_workspace_name")),
        APPROVAL_CROSS_PROJECT: bool(result.get("cross_project")),
    }, ""


async def create_card(card: Any, thread_id: str, metadata: Mapping[str, Any], enabled: bool) -> tuple[Any, str]:
    """确认卡前解析 create 的目标项目与模型；任一失败就不弹卡，把错误（含候选）交给模型。"""
    card, blocked = await create_target_card(card, thread_id, enabled)
    if blocked or not enabled:
        return card, blocked
    return await create_model_card(card, metadata)
