from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.messages_result import MessagesResult
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.providers.llm.general_messages.usage_aliases import REASONING_TOKEN_ALIASES
from stabledge_mh.providers.llm.thinking_token_splitter import estimate_thinking_tokens

# Usage key the billing path reads; absent means zero.
_REASONING_TOKENS = "reasoning_tokens"


def assemble_messages_result(raw: dict[str, Any], relay_context: RelayContext) -> MessagesResult:
    usage = extract_messages_usage(raw.get("usage"))
    content = raw.get("content")
    if not isinstance(content, list):
        content = []
    blocks = [dict(block) for block in content if isinstance(block, dict)]
    # The Messages protocol folds thinking into output_tokens. Without a
    # reported count, split it by the size of the thinking blocks, as the
    # other Messages adapters do.
    if _REASONING_TOKENS not in usage:
        estimated = estimate_thinking_tokens(blocks, usage["output_tokens"])
        if estimated > 0:
            usage[_REASONING_TOKENS] = estimated
    return MessagesResult(
        message_id=_optional_string(raw.get("id")),
        type=str(raw.get("type") or "message"),
        role=str(raw.get("role") or "assistant"),
        content=blocks,
        provider=ProviderEnum.MINIMAX.value,
        model=str(raw.get("model") or relay_context.provider_model),
        usage=usage,
        stop_reason=_optional_string(raw.get("stop_reason")),
        stop_sequence=_optional_string(raw.get("stop_sequence")),
        raw_response=raw,
        metadata={"status": "completed"},
    )


def extract_messages_usage(raw: object) -> dict[str, int]:
    source = raw if isinstance(raw, dict) else {}
    input_tokens = _non_negative_int(source.get("input_tokens"))
    output_tokens = _non_negative_int(source.get("output_tokens"))
    usage = {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": input_tokens + output_tokens,
    }
    for key in ("cache_creation_input_tokens", "cache_read_input_tokens"):
        if key in source:
            usage[key] = _non_negative_int(source.get(key))
    _merge_reasoning_tokens(usage, source)
    return usage


def merge_messages_usage(target: dict[str, int], raw: object) -> None:
    source = raw if isinstance(raw, dict) else {}
    for key in (
        "input_tokens",
        "output_tokens",
        "cache_creation_input_tokens",
        "cache_read_input_tokens",
    ):
        if key in source:
            target[key] = _non_negative_int(source.get(key))
    _merge_reasoning_tokens(target, source)
    target["total_tokens"] = target.get("input_tokens", 0) + target.get("output_tokens", 0)


def _merge_reasoning_tokens(target: dict[str, int], source: dict[str, Any]) -> None:
    """Take the first reported thinking-token alias; keep the key only when non-zero."""
    for key in REASONING_TOKEN_ALIASES:
        if source.get(key) is None:
            continue
        value = _non_negative_int(source.get(key))
        if value > 0:
            target[_REASONING_TOKENS] = value
        return


def _non_negative_int(value: object) -> int:
    if isinstance(value, bool):
        return 0
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _optional_string(value: object) -> str | None:
    return value if isinstance(value, str) else None
