"""本地核心 `/v1/messages` 非流式响应 → sidecar 吃的 DAB 形状。

sidecar 各处读的是 DAB 包过的 OpenAI 形：`{choices:[{message:{content, tool_calls, thinking_blocks}}], usage}`
（`stream_events._chat_result_from_generate_data`、标题 / 提交信息等旁路直接取 `choices[0].message.content`）。
核心回 Anthropic `content[]`，在这里转一次，下游都不用改。
"""

from __future__ import annotations

import json
from typing import Any

from . import constants as c


def wire_usage(usage: Any) -> dict[str, Any] | None:
    """Anthropic usage → sidecar wire usage（缓存两项改名；口径标记原样带过）。"""
    if not isinstance(usage, dict):
        return None
    out: dict[str, Any] = {}
    for source, target in c.USAGE_FIELD_MAP.items():
        value = usage.get(source)
        if isinstance(value, int | float) and not isinstance(value, bool):
            out[target] = int(value)
    for flag in c.USAGE_FLAGS:
        if isinstance(usage.get(flag), bool):
            out[flag] = usage[flag]
    return out or None


def merge_usage(current: dict[str, Any], incoming: Any) -> None:
    """流里多次出现的 usage 按字段取最大值合并（message_start 给输入，message_delta 给输出）。"""
    mapped = wire_usage(incoming)
    for key, value in (mapped or {}).items():
        if isinstance(value, bool):
            current[key] = value
        else:
            current[key] = max(int(current.get(key) or 0), value)


def thinking_block(block: dict[str, Any]) -> dict[str, Any] | None:
    """响应里的思考块 → 下一轮原样回送的 `thinking_blocks` 项。"""
    if block.get("type") == c.BLOCK_REDACTED_THINKING:
        return {"type": c.BLOCK_REDACTED_THINKING, "data": block.get("data")} if block.get("data") else None
    thinking, signature = str(block.get("thinking") or ""), str(block.get("signature") or "")
    if not thinking and not signature:
        return None
    out: dict[str, Any] = {"type": c.BLOCK_THINKING, "thinking": thinking}
    if signature:
        out["signature"] = signature
    return out


def generate_data(response: Any) -> dict[str, Any]:
    """Anthropic Messages 响应 → `{choices:[{message}], usage, stop_reason, model}`。"""
    body = response if isinstance(response, dict) else {}
    texts: list[str] = []
    tool_calls: list[dict[str, Any]] = []
    thinking_blocks: list[dict[str, Any]] = []
    reasoning: list[str] = []
    for block in body.get("content") or []:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == c.BLOCK_TEXT:
            texts.append(str(block.get("text") or ""))
        elif kind == c.BLOCK_TOOL_USE:
            arguments = block.get("input") if isinstance(block.get("input"), dict) else {}
            tool_calls.append(
                {
                    "id": str(block.get("id") or ""),
                    "type": "function",
                    "function": {
                        "name": str(block.get("name") or ""),
                        "arguments": json.dumps(arguments, ensure_ascii=False),
                    },
                }
            )
        elif kind in (c.BLOCK_THINKING, c.BLOCK_REDACTED_THINKING):
            if (kept := thinking_block(block)) is not None:
                thinking_blocks.append(kept)
                reasoning.append(str(kept.get("thinking") or ""))
    message: dict[str, Any] = {"role": c.ROLE_ASSISTANT, "content": "".join(texts)}
    if tool_calls:
        message["tool_calls"] = tool_calls
    if thinking_blocks:
        message["thinking_blocks"] = thinking_blocks
    if any(reasoning):
        message["reasoning_content"] = "".join(reasoning)
    data: dict[str, Any] = {"choices": [{"message": message}], "model": body.get("model")}
    if usage := wire_usage(body.get("usage")):
        data["usage"] = usage
    if body.get("stop_reason"):
        data["stop_reason"] = body["stop_reason"]
    if isinstance(body.get(c.EVENT_PRICING), dict):
        data[c.EVENT_PRICING] = body[c.EVENT_PRICING]
    return data
