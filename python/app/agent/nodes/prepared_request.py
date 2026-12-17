"""agent 节点组好的一次主请求（``_prepare_agent_request`` / ``prepare_forked_request`` 的返回值）。

以前是裸 6 元组、各处按下标取；改成具名元组后字段按名访问，原有的位置解包写法照样可用。
"""

from __future__ import annotations

from typing import Any, NamedTuple

from app.agent.context.cache_boundary import CacheSnapshot
from app.primitives.messages import BaseMessage


class PreparedRequest(NamedTuple):
    """绑好工具的模型、工具定义、wire 历史、发给模型的消息、system 正文与 cache 快照。"""

    llm_with_tools: Any
    enriched_tools: list[Any]
    wire_history: list[BaseMessage]
    llm_messages: list[BaseMessage]
    system_content: str
    snapshot: CacheSnapshot
