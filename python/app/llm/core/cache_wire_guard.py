"""旁路直连 DAB `/llm/chat` 的出口校验（`routing.chat_post` 调用）。

请求体必须带 `app.agent.context.cache_boundary.cache_decision_wire_fields` 写的协调器字段，缺了就拒发，
免得缓存按错的 epoch 记账。键名与 `cache_decision_wire_fields` 的一致性由 `test_core_routing.py` 守住。
本模块不 import 任何 app 模块：`routing` 在 `app.llm.proxy` 导入期就被引用，不能反向拉起 app.agent。
"""

from __future__ import annotations

from typing import Any

#: `cache_decision_wire_fields` 写进请求体的顶层协调器字段（`extra` 由调用方再合并，不在此列）。
CACHE_DECISION_WIRE_KEYS: tuple[str, ...] = ("conversation_id", "cache_epoch", "context_meta")


def require_cache_decision_wire_fields(payload: dict[str, Any]) -> None:
    missing = [key for key in CACHE_DECISION_WIRE_KEYS if key not in payload]
    if missing:
        raise ValueError(f"direct DAB chat payload lacks coordinator wire fields: {missing}")
