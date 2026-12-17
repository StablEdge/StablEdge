"""LLM proxy 层 tool_call 单点真源（P7-7/B5）。

把分散在 `serialization` / `stream` / `message_builder` 中的 tool_call
处理逻辑（解析 / 合并 / 去重 / 流式累加 / 历史 reshape）汇到一处，确保
任何字段顺序、容错策略、ID 生成规则只在本模块定义。

**Wire shape 锁值**：

- 重复 tool_call ID 在同一轮里**合并**而非拆成两条（避免宿主端 SSE
  聚合出现两个相同 id 的 tool_delta，前端用 `id`+`index` 聚合 args）。
- 缺 ID 时按 thread / turn / Agent iteration / index / tool name 生成确定性
  `call_*` ID；同一 chunk 重建或重试不会漂移，不同 iteration 不碰撞。
- `parse_arguments` 失败一律返回 `{}` 而非抛错——OpenAI 偶发返回非法
  JSON 字符串，不能让上游链路因此中断。

公开接口（业务侧 import 这些；不要再去 `serialization` 拿 `_xxx`）：

- `parse_arguments(raw)`：把 OpenAI 协议的 `arguments` 字段（dict / 字符串
  / 其它）归一化成 `dict`；解析失败一律返回 `{}`。
- `merge_args(current, incoming)`：把两个 args dict 合并，左值的非空字段
  优先保留——用于"同一 tool_call 被 backend 拆成多个 chunk 时把 args 拼回去"。
- `normalize_calls(tool_calls)`：tool_calls 列表去重、确定性补 ID、合并 args，
  保持原顺序。LangChain 同一轮内出现重复 ID 时由这里负责合并。
- `reshape_history_calls(items)`：前端 history 里的 tool_calls dict 列表
  → `AIMessage.tool_calls` 期望的纯 dict 形态。
- `history_call_args(tc)`：前端 history 里一条调用的参数（优先 `wire_args` 原串，退回 `args`）。
- `accumulate_stream_chunk(acc, idx, tc_id, tc_name, tc_args)`：streaming
  解析时按 `index` 累加 tool_call delta，原地修改 `acc`。
- `finalize_stream_calls(acc)`：把累加器转成 `[{name, args, id}]` 列表，
  args 解析失败 fallback 到 `{}`，id 缺失时确定性补齐。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from hashlib import sha256
from typing import Any

from app.agent.skill_identity import is_skill_tool
from app.runtime.context import current_agent_iteration, current_thread_id, current_turn_id

from .tool_args_repair import ToolArgsScanner, repair_missing_values

# 流式累加槽位里放参数扫描器的键：它跨片记住字符串 / 嵌套状态，用于逐片补缺失值。
STREAM_SCANNER_KEY = "scanner"
# 前端 history 工具调用上的参数字段：解析好的对象（旧载荷）与模型发出的参数原串（与前端 segmentTypes 一致）。
HISTORY_ARGS_KEY = "args"
HISTORY_WIRE_ARGS_KEY = "wire_args"

logger = logging.getLogger(__name__)


def deterministic_call_id(index: int, name: str) -> str:
    """为缺失的 provider tool ID 生成可重放的稳定 ID。"""
    seed = "\x1f".join(
        (
            current_thread_id.get() or "",
            current_turn_id.get() or "",
            str(current_agent_iteration.get()),
            str(index),
            name,
        )
    )
    return f"call_{sha256(seed.encode('utf-8')).hexdigest()[:24]}"


def parse_arguments(raw: Any) -> dict[str, Any]:
    """OpenAI tool_call `arguments` → `dict`。失败 / 非 dict 一律 `{}`。"""
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        parsed = loads_with_repair(raw)
        return parsed if isinstance(parsed, dict) else {}
    return {}


def loads_with_repair(raw: str) -> Any:
    """``json.loads``；失败时补上缺失的值（``"k": }`` → ``"k": ""}``）再解析一次，仍失败返回 None。"""
    try:
        return json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        pass
    repaired, count = repair_missing_values(raw)
    if not count:
        return None
    try:
        return json.loads(repaired)
    except json.JSONDecodeError:
        return None


def _loads_strict(raw: str) -> Any:
    """严格 ``json.loads``，失败返回 None（不做任何修复）。"""
    try:
        return json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return None


def merge_args(current: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """把两份 args 合并：左值已存在的非空字段不被覆盖。

    用于 LangChain 重复 ID 合并：第一次见到的 `args` 是部分 chunk 拼起来
    的，第二次见到时往里面补缺字段，不能反过来覆盖已经成型的字段。
    """
    if not current:
        return dict(incoming)
    if not incoming:
        return dict(current)

    merged = dict(current)
    for key, value in incoming.items():
        if key not in merged or merged[key] in ("", None, [], {}):
            merged[key] = value
    return merged


def normalize_calls(tool_calls: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """LangChain tool_calls 列表归一化：去重、补 ID、合并 args，保持原顺序。

    顺序锁定：以"第一次出现的 key"为准，后续重复项把字段往进合并；这样
    宿主端 SSE 聚合 / 前端展示的 tool_call 顺序与首次 chunk 抵达顺序
    一致。
    """
    ordered_keys: list[str] = []
    normalized: dict[str, dict[str, Any]] = {}

    for idx, tc in enumerate(tool_calls or []):
        if not isinstance(tc, dict):
            continue

        tc_id = str(tc.get("id") or "").strip()
        name = str(tc.get("name") or "").strip()
        args = parse_arguments(tc.get("args", {}))

        key = tc_id or f"anon::{idx}::{name or 'tool'}"
        if key not in normalized:
            ordered_keys.append(key)
            normalized[key] = {
                "id": tc_id or deterministic_call_id(idx, name),
                "name": name,
                "args": args,
            }
            continue

        existing = normalized[key]
        if name and (not existing["name"] or len(name) > len(existing["name"])):
            existing["name"] = name
        existing["args"] = merge_args(existing["args"], args)

    return [normalized[key] for key in ordered_keys]


def history_call_args(tc: Mapping[str, Any]) -> dict[str, Any]:
    """前端 history 里一条工具调用的参数；读历史调用参数的地方一律经这里。

    新前端把模型发出的参数原串放在 ``wire_args``：前端 ``JSON.parse`` 会把 ``30.0`` 变成 ``30``、把超过
    2^53 的整数舍入、把整数键提到前面，下一轮 ``json.dumps`` 出来的字节就与轮内不同。原串在这里解析（与
    流式聚合同一个容错口径）。没有原串（旧会话、旧前端）或解析不出对象时退回 ``args``，不抛错。

    Skill 调用（Q279）的参数一律不改写：DAB 按配对的 tool_call 校验结果，参数变了就判 TOOL_PAIR_INVALID。
    原串只按严格 JSON 解析，不补缺失值；解析不出对象时退回当时落库的 ``args``。
    """
    fallback = tc.get(HISTORY_ARGS_KEY)
    args = fallback if isinstance(fallback, dict) else {}
    raw = tc.get(HISTORY_WIRE_ARGS_KEY)
    if not isinstance(raw, str) or not raw.strip():
        return args
    parsed = _loads_strict(raw) if is_skill_tool(tc.get("name")) else loads_with_repair(raw)
    if isinstance(parsed, dict):
        return parsed
    logger.debug("History tool call wire_args is not a JSON object; falling back to args | id=%s", tc.get("id"))
    return args


def reshape_history_calls(items: list[Any] | None) -> list[dict[str, Any]]:
    """前端 history 中的 tool_calls 形态 → `AIMessage.tool_calls` 期望形态。

    每项保留 `{id, name, args}` 三个字段，缺失字段补默认值（参数见 `history_call_args`）；非 dict 项
    跳过（前端理论上不该这么发，但容错总比崩 LangChain 好）。
    """
    out: list[dict[str, Any]] = []
    for tc in items or []:
        if not isinstance(tc, dict):
            continue
        out.append(
            {
                "id": tc.get("id", ""),
                "name": tc.get("name", ""),
                "args": history_call_args(tc),
            }
        )
    return out


def accumulate_stream_chunk(
    acc: dict[int, dict[str, Any]],
    idx: int,
    tc_id: str,
    tc_name: str,
    tc_args: str,
) -> str:
    """流式 tool_call delta 累加：原地修改 `acc`，返回应下发的 args 片段。

    - `idx` 第一次出现时初始化 `{id, name, args=""}`；
    - `tc_id` / `tc_name` 非空时覆盖（backend 倾向 chunk0 给 id，后续给 args）；
    - `tc_args` 非空时**追加**到字符串末尾，不解析（解析交给
      `finalize_stream_calls`）。追加前经扫描器补上缺失的值（见 `tool_args_repair`），
      返回值就是补过的片段，调用方必须下发它而不是原片段。
    """
    if idx not in acc:
        acc[idx] = {"id": tc_id, "name": tc_name, "args": ""}
    if tc_id:
        acc[idx]["id"] = tc_id
    if tc_name:
        acc[idx]["name"] = tc_name
    if not tc_args:
        return tc_args
    scanner = acc[idx].setdefault(STREAM_SCANNER_KEY, ToolArgsScanner())
    fragment = scanner.feed(tc_args)
    acc[idx]["args"] += fragment
    return fragment


def finalize_stream_calls(acc: dict[int, dict[str, Any]]) -> list[dict[str, Any]]:
    """把流式累加器 `acc` 翻成 `[{name, args, id}]` 列表，按 `idx` 升序。

    - args 是空串 → `{}`；非空走 `json.loads`，失败 fallback `{}`；
    - id 缺失 → 按当前 thread / turn / iteration / idx / name 确定性补齐；
    - 其它字段不再做归一化（这一步主要给 trace 用，正式 wire 已经在
      stream chunk 里写好了 `tool_call_chunks`，LangChain 自己聚合）。
    """
    tc_list: list[dict[str, Any]] = []
    for idx in sorted(acc.keys()):
        tc = acc[idx]
        args = parse_arguments(tc["args"]) if tc["args"] else {}
        tc_list.append(
            {
                "name": tc["name"],
                "args": args,
                "id": tc["id"] or deterministic_call_id(idx, tc["name"]),
            }
        )
    return tc_list
