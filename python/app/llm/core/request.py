"""sidecar 推理请求体（DAB wire 形状）→ 本地核心 `messages` 请求体（沿用 `/v1/messages` 的形状）。

sidecar 各处组的都是 DAB 形状的 payload：`{model_key, messages(OpenAI 风格), params, extra, conversation_id}`
（`app.llm.proxy.request`、标题 / 提交信息等旁路）。DAB 自己在服务端把它转成 Anthropic 形状再发给
model-hub；Me 没有 DAB，这一步挪到 sidecar（总对齐稿附录A §4.7），转换口径照 DAB
`models/message_convert.py` + `models/model_hub/llm_request_builder.py`，差别：

- thinking 回送块按原样保留 `redacted_thinking` 与只有签名的 thinking 块（DAB 会丢）；
- `quota_request_id / attempt_id / cache_epoch / context_meta` 是 DAB 的配额与缓存协议，Me 不发；
- 会话归属与用途改走 `CallContext`（组件记用量用，原来是 `X-Usage-*` 请求头）。
"""

from __future__ import annotations

import json
import re
from typing import Any

from . import constants as c
from .client import CallContext

_MEMORY_CALLER = re.compile(c.MEMORY_CALLER_PATTERN)
_CONFIG_REVISION = re.compile(c.CONFIG_REVISION_PATTERN)
_DATA_URL = re.compile(r"^data:(image/[a-zA-Z0-9.+-]+);base64,(.+)$", re.DOTALL)
_THINKING_TYPES = frozenset({c.BLOCK_THINKING, c.BLOCK_REDACTED_THINKING})
_TOOL_USE_TYPES = frozenset({c.BLOCK_TOOL_USE, c.BLOCK_TOOL_USE_DELTA})


def _image_block(block: dict[str, Any]) -> dict[str, Any] | None:
    """OpenAI `image_url` → Anthropic `image`（data URL 拆成 base64 源，其余按 url 源）。"""
    payload = block.get("image_url")
    url = str((payload.get("url") if isinstance(payload, dict) else payload) or "").strip()
    if not url:
        return None
    match = _DATA_URL.match(url)
    if not match:
        return {"type": c.BLOCK_IMAGE, "source": {"type": "url", "url": url}}
    media = match.group(1).lower()
    return {
        "type": c.BLOCK_IMAGE,
        "source": {
            "type": "base64",
            "media_type": media if media in c.ALLOWED_IMAGE_MEDIA else c.FALLBACK_IMAGE_MEDIA,
            "data": match.group(2),
        },
    }


def _block(item: Any) -> dict[str, Any] | None:
    if isinstance(item, str):
        return {"type": c.BLOCK_TEXT, "text": item} if item else None
    if isinstance(item, dict):
        if item.get("type") == c.BLOCK_IMAGE_URL:
            return _image_block(item)
        if item.get("type"):
            return dict(item)
        text = item.get("text") or item.get("content")
        return {"type": c.BLOCK_TEXT, "text": str(text)} if text else None
    return {"type": c.BLOCK_TEXT, "text": str(item)} if item else None


def content_blocks(content: Any) -> list[dict[str, Any]]:
    """任意 content → Anthropic 块列表（空文本丢弃）。"""
    if isinstance(content, str):
        return [{"type": c.BLOCK_TEXT, "text": content}] if content else []
    items = content if isinstance(content, list) else [content]
    return [block for block in (_block(item) for item in items) if block is not None]


def _compact(blocks: list[dict[str, Any]]) -> str | list[dict[str, Any]]:
    """只有一个文本块时退化成字符串（与 DAB 发给 model-hub 的形状一致，缓存前缀稳定）。"""
    if not blocks:
        return ""
    if len(blocks) == 1 and blocks[0].get("type") == c.BLOCK_TEXT and "cache_control" not in blocks[0]:
        return str(blocks[0].get("text") or "")
    return blocks


def _tool_input(arguments: Any) -> dict[str, Any]:
    if isinstance(arguments, dict):
        return arguments
    try:
        parsed = json.loads(arguments) if isinstance(arguments, str) and arguments.strip() else {}
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _tool_use_blocks(raw_calls: Any) -> list[dict[str, Any]]:
    """OpenAI `tool_calls` → `tool_use` 块；缺 id 或缺名字的调用丢掉（不伪造 id，见 serialization）。"""
    blocks: list[dict[str, Any]] = []
    for call in raw_calls if isinstance(raw_calls, list) else []:
        if not isinstance(call, dict):
            continue
        function = call.get("function") if isinstance(call.get("function"), dict) else {}
        call_id, name = str(call.get("id") or ""), str(function.get("name") or "")
        if call_id and name:
            blocks.append(
                {"type": c.BLOCK_TOOL_USE, "id": call_id, "name": name, "input": _tool_input(function.get("arguments"))}
            )
    return blocks


def _thinking_blocks(raw: Any) -> list[dict[str, Any]]:
    """回送上一轮的思考块：thinking（有正文或签名）与 redacted_thinking 原样带回，字节不动。"""
    kept: list[dict[str, Any]] = []
    for block in raw if isinstance(raw, list) else []:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == c.BLOCK_THINKING and (block.get("thinking") or block.get("signature")):
            kept.append(dict(block))
        elif kind == c.BLOCK_REDACTED_THINKING and block.get("data"):
            kept.append(dict(block))
    return kept


def _assistant(entry: dict[str, Any]) -> dict[str, Any]:
    body = [b for b in content_blocks(entry.get("content")) if b.get("type") not in _TOOL_USE_TYPES]
    inline_thinking = [b for b in body if b.get("type") in _THINKING_TYPES]
    body = [b for b in body if b.get("type") not in _THINKING_TYPES]
    thinking = _thinking_blocks(entry.get("thinking_blocks")) or _thinking_blocks(inline_thinking)
    tool_uses = _tool_use_blocks(entry.get("tool_calls"))
    if not thinking and not tool_uses:
        return {"role": c.ROLE_ASSISTANT, "content": _compact(body)}
    # Anthropic 规范：思考块在最前，tool_use 在最后。
    return {"role": c.ROLE_ASSISTANT, "content": [*thinking, *body, *tool_uses]}


def _is_tool_results(entry: dict[str, Any] | None) -> bool:
    content = entry.get("content") if entry and entry.get("role") == c.ROLE_USER else None
    return (
        isinstance(content, list)
        and bool(content)
        and all(isinstance(b, dict) and b.get("type") == c.BLOCK_TOOL_RESULT for b in content)
    )


def split_system(messages: list[dict[str, Any]]) -> tuple[str | list[dict[str, Any]] | None, list[dict[str, Any]]]:
    """开头连续的 system 消息并成 `system`；后面的照 DAB 当 user 发。"""
    head = 0
    while head < len(messages) and messages[head].get("role") == c.ROLE_SYSTEM:
        head += 1
    if not head:
        return None, messages
    if head == 1:
        system = _compact(content_blocks(messages[0].get("content")))
        return (system or None), messages[1:]
    texts = [
        str(b.get("text") or "")
        for entry in messages[:head]
        for b in content_blocks(entry.get("content"))
        if b.get("type") == c.BLOCK_TEXT
    ]
    return ("\n\n".join(t for t in texts if t) or None), messages[head:]


def to_anthropic_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """连续的工具结果并成一条 user 消息（并行 tool_use 的结果必须紧跟在同一条里）。"""
    out: list[dict[str, Any]] = []
    for entry in messages:
        role = entry.get("role")
        if role == c.ROLE_ASSISTANT:
            out.append(_assistant(entry))
        elif role == c.ROLE_TOOL and entry.get("tool_call_id"):
            block = {
                "type": c.BLOCK_TOOL_RESULT,
                "tool_use_id": str(entry["tool_call_id"]),
                "content": _compact(content_blocks(entry.get("content"))),
            }
            if out and _is_tool_results(out[-1]):
                out[-1]["content"].append(block)
            else:
                out.append({"role": c.ROLE_USER, "content": [block]})
        else:
            out.append({"role": c.ROLE_USER, "content": _compact(content_blocks(entry.get("content")))})
    return out


def anthropic_tool(tool: Any) -> dict[str, Any] | None:
    """OpenAI function 工具 / 已是 Anthropic 形状的工具 → `{name, description, input_schema}`。"""
    if not isinstance(tool, dict):
        return None
    if tool.get("name") and ("input_schema" in tool or "parameters" in tool):
        spec = {k: v for k, v in tool.items() if k != "parameters"}
        spec.setdefault("input_schema", tool.get("parameters") or {})
        spec.setdefault("description", "")
        return spec
    function = tool.get("function") if isinstance(tool.get("function"), dict) else None
    if not function or not function.get("name"):
        return None
    return {
        "name": str(function["name"]),
        "description": str(function.get("description") or ""),
        "input_schema": function.get("parameters") or {"type": "object", "properties": {}},
    }


def anthropic_tool_choice(choice: Any) -> dict[str, Any] | None:
    """OpenAI `tool_choice` → Anthropic；已是 Anthropic 形状的原样带过。"""
    if isinstance(choice, str):
        mapped = {"auto": "auto", "required": "any", "any": "any", "none": "none"}.get(choice.strip().lower())
        return {"type": mapped} if mapped else None
    if not isinstance(choice, dict):
        return None
    function = choice.get("function") if isinstance(choice.get("function"), dict) else None
    if function and function.get("name"):
        return {"type": "tool", "name": str(function["name"])}
    return dict(choice) if choice.get("type") in {"auto", "any", "tool", "none"} else None


def _thinking(value: Any) -> dict[str, Any] | None:
    if isinstance(value, bool):
        return {"type": c.THINKING_TYPE_ENABLED if value else c.THINKING_TYPE_DISABLED}
    if isinstance(value, str) and value.strip() in c.THINKING_TYPE_VALUES:
        return {"type": value.strip()}
    if isinstance(value, dict) and value.get("type") in c.THINKING_TYPE_VALUES:
        return dict(value)
    return None


def messages_body(payload: dict[str, Any], *, stream: bool) -> dict[str, Any]:
    """DAB 形状 payload → `/v1/messages` 请求体。输出上限不设：核心按模型注册的最大输出决定。"""
    system, rest = split_system([m for m in payload.get("messages") or [] if isinstance(m, dict)])
    body: dict[str, Any] = {
        "model": str(payload.get("model_key") or ""),
        "messages": to_anthropic_messages(rest),
        "stream": stream,
    }
    if system is not None:
        body["system"] = system
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
    for source, target in c.SAMPLING_PARAMS.items():
        if params.get(source) not in (None, "", []):
            body[target] = params[source]
    if (thinking := _thinking(params.get("thinking"))) is not None:
        body["thinking"] = thinking
    effort = str(params.get("reasoning_effort") or "").strip().lower()
    if effort in c.REASONING_EFFORT_VALUES:
        body["reasoning_effort"] = effort
    extra = payload.get("extra") if isinstance(payload.get("extra"), dict) else {}
    if tools := [spec for spec in map(anthropic_tool, extra.get("tools") or []) if spec is not None]:
        body["tools"] = tools
        if (choice := anthropic_tool_choice(extra.get("tool_choice"))) is not None:
            body["tool_choice"] = choice
    return body


def call_context(payload: dict[str, Any]) -> CallContext:
    """用量归属（会话、用途）。

    记忆维护（Q-554）按宿主给的调用编号 `extra.caller` 记，宿主再按它和用途拉回这次调用的用量行对账；
    编号缺失或不合规矩时退回 `conversation_id`（宿主查不到行，只会当成结果未知，不会误结算）。
    期望配置版本和上游请求数上限（Q-554b）也只在记忆维护时透传；格式不对的由路由先拒掉，这里不再带。
    """
    extra = payload.get("extra") if isinstance(payload.get("extra"), dict) else {}
    purpose = str(extra.get("purpose") or "").strip()
    caller = str(payload.get("conversation_id") or "").strip()
    revision = ""
    attempts: int | None = None
    if purpose == c.PURPOSE_MEMORY_MAINTENANCE:
        call_id = extra.get(c.EXTRA_CALLER)
        if isinstance(call_id, str) and _MEMORY_CALLER.fullmatch(call_id):
            caller = call_id
        expected = extra.get(c.EXTRA_EXPECTED_CONFIG_REVISION)
        if isinstance(expected, str) and _CONFIG_REVISION.fullmatch(expected):
            revision = expected
        cap = extra.get(c.EXTRA_MAX_UPSTREAM_ATTEMPTS)
        if isinstance(cap, int) and not isinstance(cap, bool) and cap > 0:
            attempts = cap
    return CallContext(
        caller=caller, purpose=purpose, expected_config_revision=revision, max_upstream_attempts=attempts
    )
