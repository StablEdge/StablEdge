"""LangChain messages → desktopAgentBackend OpenAI-style payload。

`_messages_to_dicts` 是 sidecar → backend wire 的核心序列化器，**任何**
字段顺序 / 默认值 / 容错分支的变化都会让线上 conversation 漂移。本模块
保持与原 `backend_proxy_model.py` 行为 1:1：

- assistant content 为 list 形式时，剔除 `tool_use` / `tool_use_delta`
  block（这些只属于 Anthropic 协议，OpenAI 协议改用 `tool_calls`）；
  剔除后只剩单个 text block 时退化成纯字符串，避免后端拒收。
- assistant 带 `tool_calls` 时，`reasoning_content` 字段哪怕为空也要塞
  一个空串：DeepSeek `thinking` 模式与 `tool_calls` 共存时若无此字段会
  返 422。
- `tool_call.normalize_calls` 同步处理重复 ID（按 ordered keys 合并），
  保证宿主端 SSE 聚合不会出现"两个相同 id 的 tool_call"。
- 空 ID 的 tool call 丢弃、缺 `tool_call_id` 的 `role=tool` 退化成 `user`：
  两者都是上游必然 400 的非法形状，且**不**补造 ID（整改要求 §四：伪造 ID
  会继续破坏模型上下文）。真正的配对修复在 `agent.context.tool_turns`。

# P7-7/B5：tool_call 解析 / 合并 / 归一化的真源在 `tool_call.py`，本模块
# 只导入其公开接口；下面三个 `_xxx` 别名仅为保持现有 import 站点不破坏。
"""

from __future__ import annotations

import json
import logging
from typing import Any

from app.primitives.messages import BaseMessage

from .constants import BLOCK_FIELD_TEXT, BLOCK_FIELD_TYPE, CONTENT_BLOCK_TEXT
from .tool_call import (
    merge_args as _merge_tool_call_args,
)
from .tool_call import (
    normalize_calls as _normalize_langchain_tool_calls,
)
from .tool_call import (
    parse_arguments as _parse_tool_call_arguments,
)

logger = logging.getLogger(__name__)

__all__ = [
    "_merge_tool_call_args",
    "_messages_to_dicts",
    "_normalize_langchain_tool_calls",
    "_parse_tool_call_arguments",
    "messages_to_dicts",
]


def _messages_to_dicts(messages: list[BaseMessage]) -> list[dict]:
    """Convert LangChain messages to OpenAI-style dicts.

    Handles reasoning_content/thinking fields required by DeepSeek when
    thinking mode is enabled alongside tool_calls.
    """
    result = []
    for idx, m in enumerate(messages):
        if m.type == "human":
            role = "user"
        elif m.type == "ai":
            role = "assistant"
        elif m.type == "system":
            role = "system"
        elif m.type == "tool":
            role = "tool"
        else:
            role = m.type
        content = m.content
        raw_tool_calls = getattr(m, "tool_calls", None) or []

        if role == "assistant" and isinstance(content, list) and raw_tool_calls:
            content = [
                b for b in content if not (isinstance(b, dict) and b.get("type") in ("tool_use", "tool_use_delta"))
            ]
            # 只剔 tool_use；thinking / redacted_thinking（含仅签名块）原样保留、字节不动。
            if (
                len(content) == 1
                and isinstance(content[0], dict)
                and content[0].get(BLOCK_FIELD_TYPE) == CONTENT_BLOCK_TEXT
            ):
                content = content[0].get(BLOCK_FIELD_TEXT, "")
            elif not content:
                content = ""

        entry: dict[str, Any] = {"role": role, "content": content}

        if role == "assistant":
            extra = getattr(m, "additional_kwargs", {}) or {}
            reasoning = extra.get("reasoning_content") or extra.get("thinking") or extra.get("reasoning") or ""
            if reasoning:
                entry["reasoning_content"] = reasoning
            # thinking_blocks 隐藏协议：把上一轮 backend 回传的完整 thinking 块
            # 原样回发，model-hub 据此通过 thinking 协议校验（缺则 400）。
            thinking_blocks = extra.get("thinking_blocks")
            if thinking_blocks:
                entry["thinking_blocks"] = thinking_blocks

        if hasattr(m, "tool_calls") and m.tool_calls:
            # 出站历史里空 ID 的 tool call 先剔除再归一化：`normalize_calls` 会
            # 给缺 ID 的调用补 `call_<uuid24>`（入站聚合需要它，我们自己产的
            # 结果会用同一个 ID），但**历史**里补造出来的 ID 一定配不上任何
            # 结果，只会把客户端 bug 翻译成上游的
            # `tool_use ids were found without tool_result` 400，而且每次重发
            # ID 都不同还会击穿缓存（整改要求 §四：不要伪造 ID）。
            pairable = [tc for tc in m.tool_calls if isinstance(tc, dict) and str(tc.get("id") or "").strip()]
            dropped = len(m.tool_calls) - len(pairable)
            if dropped:
                logger.warning(
                    "Dropped %d tool_call(s) without id at message %d; upstream cannot pair them",
                    dropped,
                    idx,
                )
            deduped_tc = [
                {
                    "id": tc["id"],
                    "type": "function",
                    "function": {
                        "name": tc.get("name", ""),
                        "arguments": json.dumps(tc.get("args", {}), ensure_ascii=False),
                    },
                }
                for tc in _normalize_langchain_tool_calls(pairable)
            ]
            if deduped_tc:
                entry["tool_calls"] = deduped_tc
                if "reasoning_content" not in entry:
                    entry["reasoning_content"] = ""

        # `role=tool` 缺 `tool_call_id` 是非法入站消息（整改要求 §三 P0-2.5）：
        # 上游报 `No tool call found for function call output`。这里退化成
        # `user` 文本，让内容仍到达模型而不破坏协议——配对修复本身在
        # `agent.context.tool_turns`，序列化层只做最后的形状兜底。
        if role == "tool":
            tool_call_id = getattr(m, "tool_call_id", "") or ""
            if tool_call_id:
                entry["tool_call_id"] = tool_call_id
            else:
                logger.warning("Tool message at %d has no tool_call_id; downgrading to user text", idx)
                entry["role"] = "user"
        elif hasattr(m, "tool_call_id") and m.tool_call_id:
            entry["tool_call_id"] = m.tool_call_id
        result.append(entry)
    return result


#: 公开名：包外模块（如 ``skill_result_retry``）用它，不引用下划线名。
messages_to_dicts = _messages_to_dicts
