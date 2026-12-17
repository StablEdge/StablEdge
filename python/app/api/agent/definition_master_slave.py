"""每轮 head 里主从 / 协作对话关系的提供者（自 `definition_message` 拆出，取值与顺序不变）。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.prompts.definition_keys import HEAD_CO_CONVERSATIONS, HEAD_LEAD_CONVERSATION, RETIRED_HEAD_KEYS
from app.agent.prompts.definition_providers import HeadProvider
from app.agent.prompts.thread_links_head import co_conversations_value, lead_conversation_value


def _has_thread_links(ctx: Mapping[str, Any]) -> bool:
    return ctx.get("thread_links") is not None


#: 按 `TURN_PROVIDERS` 中原有位置展开：旧键清空在前，新键在后。
THREAD_LINK_PROVIDERS: tuple[HeadProvider, ...] = (
    # 改名前的两个键恒为空：模型看过的在升级首轮写一次清空（书写顺序在新键之前），没看过的不发。
    # 与新键同一适用条件：宿主没取到关系时旧键也保持原样，免得旧值清了、新值还没到。
    *(HeadProvider(key=key, compute=lambda _ctx: "", applies=_has_thread_links) for key in RETIRED_HEAD_KEYS),
    # 协作关系由宿主下发；没取到（None）时本轮不出值，空关系表示已清空。
    *(
        HeadProvider(key=key, compute=lambda ctx, f=value: f(ctx["thread_links"]), applies=_has_thread_links)
        for key, value in (
            (HEAD_CO_CONVERSATIONS, co_conversations_value),
            (HEAD_LEAD_CONVERSATION, lead_conversation_value),
        )
    ),
)
