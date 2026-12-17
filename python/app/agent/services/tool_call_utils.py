"""Pure-function utilities for tool call processing.

Extracted from graph.py — no external dependencies beyond stdlib.
"""

from __future__ import annotations

from typing import Any

_FILE_PATH_TOOL_KEYS = frozenset(
    [
        "path",
        "file_path",
        "filepath",
        "filename",
        "source_path",
        "target_path",
        "directory",
    ]
)


def merge_tool_call_args(
    current: dict[str, Any],
    incoming: dict[str, Any],
) -> dict[str, Any]:
    """Merge two tool-call arg dicts, keeping non-empty values from *current*."""
    if not current:
        return dict(incoming)
    if not incoming:
        return dict(current)

    merged = dict(current)
    for key, value in incoming.items():
        if key not in merged or merged[key] in ("", None, [], {}):
            merged[key] = value
    return merged


def normalize_tool_calls(
    tool_calls: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """De-duplicate and normalise a list of raw tool-call dicts."""
    ordered_keys: list[str] = []
    normalized: dict[str, dict[str, Any]] = {}

    for idx, tc in enumerate(tool_calls or []):
        if not isinstance(tc, dict):
            continue

        tc_id = str(tc.get("id") or "").strip()
        name = str(tc.get("name") or "").strip()
        raw_args = tc.get("args", {}) or {}
        args = raw_args if isinstance(raw_args, dict) else {}
        key = tc_id or f"anon::{idx}::{name or 'tool'}"

        if key not in normalized:
            ordered_keys.append(key)
            normalized[key] = {
                "id": tc_id,
                "name": name,
                "args": args,
            }
            continue

        existing = normalized[key]
        if name and (not existing["name"] or len(name) > len(existing["name"])):
            existing["name"] = name
        existing["args"] = merge_tool_call_args(existing["args"], args)

    return [normalized[key] for key in ordered_keys]


def _flatten_usage_details(
    base: dict[str, Any],
    input_details: Any,
    output_details: Any,
) -> dict[str, Any]:
    """把 LangChain usage_metadata 的 details 子对象拍平进规范 usage dict。

    这是**兜底路径**：DAB 代理（`app.llm.proxy.stream`）会把带口径标记与权威总量的
    完整规范 usage 挂在 ``response_metadata["usage"]``，`extract_usage` 优先取它。
    只有其它 LangChain 模型（或旧消息）只带 ``usage_metadata`` 时才走这里；此时没有
    口径标记，`context_tokens_from_usage` 会按保守口径（Anthropic 五轴相加）归一。

    规范 ``last_api_usage`` 形状：
      ``input_tokens`` / ``output_tokens`` / ``total_tokens`` +
      ``cache_read_tokens`` / ``cache_creation_tokens`` / ``reasoning_tokens``
      （+ 可选口径标记，见 `app.agent.context.tokens`）。
    其中 cache_* 取自 ``input_token_details``、reasoning 取自 ``output_token_details``。
    """
    if isinstance(input_details, dict):
        if input_details.get("cache_read"):
            base["cache_read_tokens"] = int(input_details["cache_read"])
        if input_details.get("cache_creation"):
            base["cache_creation_tokens"] = int(input_details["cache_creation"])
    if isinstance(output_details, dict) and output_details.get("reasoning"):
        base["reasoning_tokens"] = int(output_details["reasoning"])
    return base


def extract_usage(resp: Any) -> dict[str, Any] | None:
    """Best-effort extraction of token usage from an LLM response object."""
    meta = getattr(resp, "response_metadata", None) or {}
    usage = meta.get("usage") or meta.get("token_usage")
    if isinstance(usage, dict):
        return usage

    usage_meta = getattr(resp, "usage_metadata", None)
    # LangChain 的 usage_metadata 是 TypedDict（运行时即 dict），
    # `hasattr(dict, "input_tokens")` 恒为 False——必须按 dict 取，否则
    # 流式/非流式回传的真实 usage 会被静默丢弃，退回字符估算。
    if isinstance(usage_meta, dict) and usage_meta:
        return _flatten_usage_details(
            {
                "input_tokens": usage_meta.get("input_tokens", 0),
                "output_tokens": usage_meta.get("output_tokens", 0),
                "total_tokens": usage_meta.get("total_tokens", 0),
            },
            usage_meta.get("input_token_details"),
            usage_meta.get("output_token_details"),
        )
    if usage_meta is not None and hasattr(usage_meta, "input_tokens"):
        return _flatten_usage_details(
            {
                "input_tokens": getattr(usage_meta, "input_tokens", 0),
                "output_tokens": getattr(usage_meta, "output_tokens", 0),
                "total_tokens": getattr(usage_meta, "total_tokens", 0),
            },
            getattr(usage_meta, "input_token_details", None),
            getattr(usage_meta, "output_token_details", None),
        )

    return None


def extract_file_paths_from_results(
    results: list[tuple[Any, dict[str, Any]]],
) -> list[str]:
    """Best-effort extraction of file paths touched by tool invocations."""
    paths: list[str] = []
    for _, tr in results:
        paths.extend(file_paths_from_input(tr.get("tool_input")))
    return paths


def file_paths_from_input(tool_input: Any) -> list[str]:
    """一次工具调用入参里的文件路径。"""
    if not isinstance(tool_input, dict):
        return []
    return [val for key in _FILE_PATH_TOOL_KEYS if isinstance(val := tool_input.get(key), str) and val]
