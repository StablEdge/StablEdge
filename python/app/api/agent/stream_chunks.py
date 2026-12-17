"""模型分片（总线 `model_delta` 的 chunk）→ SSE 事件 dict 的纯翻译层。

从 `stream_routes.py` 拆出（体量治理）：本模块只承担"把 LangChain 的
content / thinking / tool_call_chunks 形态归一化为带 `"type"` 字段的 SSE 事件
dict / 帧字符串"的纯函数，不含任何流生命周期 / cancel / 路由逻辑。

`stream_routes._react_event_stream` 通过 import 复用这些 helper；测试
（`test_stream_cancel_frame.py`）依赖 `stream_routes._normalize_chunk`，该名经
`stream_routes` 的 re-import 继续可见。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.agent.context.tool_budget import MAX_SINGLE_TOOL_RESULT_CHARS, truncate_tool_result
from app.agent.services.image_injection_constants import IMAGE_INJECTION_META_KEY
from app.agent.services.nul_text import strip_nul
from app.agent.services.plugin_redaction import note_redacted_call, redact_tool_value, sanitize_tool_output
from app.agent.services.project_instruction_delivery import escape_rule_tags
from app.agent.services.wire_calls import WIRE_CALL_METADATA_KEY
from app.llm.proxy.constants import (
    BLOCK_FIELD_TEXT,
    BLOCK_FIELD_THINKING,
    BLOCK_FIELD_TYPE,
    CONTENT_BLOCK_REDACTED_THINKING,
    CONTENT_BLOCK_TEXT,
    CONTENT_BLOCK_TEXT_DELTA,
    CONTENT_BLOCK_THINKING,
    CONTENT_BLOCK_THINKING_DELTA,
)
from app.llm.proxy.skill_skipped import SKILL_SKIPPED_KEY
from app.logging_redaction import redact_credentials

from .sse import SSE, sse_frame

# 单条 `tool_end` 输出超过此长度时截断，避免 SSE 帧过大压垮宿主转发
# / 前端渲染。截断后会在结尾补"原始长度 N 字符"提示，便于前端给出"查看完整
# 输出"的引导。锁值：100 KiB。
_TOOL_OUTPUT_MAX_CHARS = 100_000
# 插件脱敏下沉到 ``plugin_redaction``（运行时 ToolMessage 共用）；旧名保留给流层与测试。
_redact_tool_value = redact_tool_value
_sanitize_tool_output = sanitize_tool_output


def _block_text(block: Any, field: str) -> str:
    """从单个 content block 中提取文本：

    - dict → `block.get(field, "")`；
    - str  → 原值；
    - 其它 → `str(block)`，空 falsy 取空串（与 `_to_text` 旧行为一致）。

    供 `_flatten_text_blocks` 与 `_normalize_chunk` 共用，避免两处对
    "block 是 dict 还是 str 还是其它"做不一致的处理。
    """
    if isinstance(block, dict):
        return block.get(field, "")
    if isinstance(block, str):
        return block
    return str(block) if block else ""


def _flatten_text_blocks(val: Any, field: str = "text") -> str:
    """把 LangChain content（str / list[block] / 其它）压成单个字符串。

    list 形态时按顺序拼接每个 block 的 `field` 文本（dict）/ 字符串本身
    （str）/ stringify 结果（其它）。`_to_text` 的实现就是
    `_flatten_text_blocks(val, "text")`。
    """
    if isinstance(val, str):
        return val
    if isinstance(val, list):
        return "".join(_block_text(block, field) for block in val)
    return str(val) if val else ""


def _to_text(val: Any) -> str:
    """legacy 入口：保留旧名供模块内调用，等价于 `_flatten_text_blocks(val, "text")`。"""
    return _flatten_text_blocks(val, "text")


def _field(obj: Any, key: str, default: Any = "") -> Any:
    """统一从 dict 或 attribute-style 对象取字段，falsy 值时回退到 `default`。

    LangChain 在不同版本里把 `tool_call_chunks` 暴露为 dict（最常见）或
    具名 tuple / pydantic model；一处 helper 把这两种形态合并。`falsy → default`
    的语义保持原有"`getattr(..., default) or default`"行为不变。
    """
    if isinstance(obj, dict):
        return obj.get(key, default) or default
    return getattr(obj, key, default) or default


def _normalize_chunk(chunk: Any) -> list[dict]:
    """模型分片 → SSE 事件 dict 列表。

    每个 chunk 可能同时携带 thinking / content / tool_call_chunks，逐项
    展开成独立事件。`tool_call_chunks` 与 `tool_calls` 二选一，避免重复
    推送（前端按 `index` + `id` 聚合 tool_delta）。

    返回的每个 dict 都以 `"type"` 字段打头，调用方用 `_frame_from_event_dict`
    序列化为线上帧。
    """
    events: list[dict] = []
    extra = chunk.additional_kwargs if hasattr(chunk, "additional_kwargs") else {}
    settlement = extra.get("quota_settlement")
    if settlement:
        events.append({"type": SSE.QUOTA_SETTLEMENT, "settlement": settlement})
    enterprise_quota = extra.get("enterprise_quota")
    if enterprise_quota:
        events.append({"type": SSE.ENTERPRISE_QUOTA, "quota": enterprise_quota})
    # 计费未落账（DAB USAGE_ACCOUNTING_UNAVAILABLE）：回答完整，只是结算待后台确认。
    # 作为独立事件外发，前端据此标记"结算确认中"并异步轮询，本轮仍以 done 正常收尾。
    accounting_pending = extra.get("usage_accounting_pending")
    if isinstance(accounting_pending, dict) and accounting_pending:
        events.append({"type": SSE.USAGE_ACCOUNTING_PENDING, **accounting_pending})
    # 企业 Skill 本轮被跳过：每条记录一帧，前端刷新目录并按 skill_uuid 去重提示。
    for skipped in extra.get(SKILL_SKIPPED_KEY) or []:
        if isinstance(skipped, dict):
            events.append({"type": SSE.SKILL_SKIPPED, **skipped})
    thinking_raw = extra.get("thinking") or extra.get("reasoning_content") or extra.get("reasoning") or ""
    if thinking_raw:
        thinking_text = _to_text(thinking_raw)
        if thinking_text:
            events.append({"type": SSE.THINKING, "content": thinking_text})
    # thinking_blocks 隐藏协议的客户端半程：backend 在 done 事件回传完整思考块，
    # `llm.proxy.stream` 存进 AIMessage.additional_kwargs 供本轮内原样回发。但下
    # 一轮历史改由前端持久化段落重建，这个字段没落过库就会凭空消失——
    # history_prefix_fingerprint 随之变化，守卫轮转 epoch，整段 prompt cache 作废
    # 重建（实测一次跨轮 miss 上游成本约 5 倍）。所以必须外发让前端存下来。
    thinking_blocks = extra.get("thinking_blocks")
    if thinking_blocks:
        events.append({"type": SSE.THINKING_BLOCKS, "blocks": thinking_blocks})

    content_val = getattr(chunk, "content", None)
    if isinstance(content_val, list):
        for block in content_val:
            if not isinstance(block, dict):
                text = _block_text(block, "text")
                if text:
                    events.append({"type": SSE.TOKEN, "content": text})
                continue
            btype = block.get(BLOCK_FIELD_TYPE, "")
            if btype in (CONTENT_BLOCK_THINKING, CONTENT_BLOCK_THINKING_DELTA):
                # 仅签名块（thinking 为空串 / 缺省 / 非字符串）没有可展示文本：不外发。
                block_thinking = block.get(BLOCK_FIELD_THINKING)
                if isinstance(block_thinking, str) and block_thinking:
                    events.append({"type": SSE.THINKING, "content": block_thinking})
            elif btype == CONTENT_BLOCK_REDACTED_THINKING:
                # 隐藏思考只有不透明 data：不外发文本、不报错；原块经 thinking_blocks
                # 原样落库回放，前端据此渲染「思考已隐藏」占位。
                continue
            elif btype in (CONTENT_BLOCK_TEXT, CONTENT_BLOCK_TEXT_DELTA):
                block_text = block.get(BLOCK_FIELD_TEXT, "")
                if block_text:
                    events.append({"type": SSE.TOKEN, "content": block_text})
    elif content_val:
        content_str = str(content_val)
        if content_str:
            events.append({"type": SSE.TOKEN, "content": content_str})

    tool_call_chunks = getattr(chunk, "tool_call_chunks", None) or []
    tool_calls = getattr(chunk, "tool_calls", None) or []
    for tc in tool_call_chunks:
        tc_name = _field(tc, "name", "")
        tc_args = _field(tc, "args", "")
        tc_id = _field(tc, "id", "")
        tc_index = _field(tc, "index", 0)
        if tc_name or tc_args:
            events.append(
                {
                    "type": SSE.TOOL_DELTA,
                    "name": tc_name,
                    "args": tc_args,
                    "id": tc_id,
                    "call_id": tc_id,
                    "index": tc_index,
                }
            )
    if not tool_call_chunks:
        for tc in tool_calls:
            tc_name = _field(tc, "name", "")
            tc_args = _field(tc, "args", {})
            tc_id = _field(tc, "id", "")
            if tc_name:
                args_str = json.dumps(tc_args, ensure_ascii=False) if isinstance(tc_args, dict) else str(tc_args)
                events.append(
                    {
                        "type": SSE.TOOL_DELTA,
                        "name": tc_name,
                        "args": args_str,
                        "id": tc_id,
                        "call_id": tc_id,
                    }
                )
    return events


def _frame_from_event_dict(evt: dict) -> str:
    """把 `_normalize_chunk` 这类已经带 `"type"` 字段的 dict 序列化成 SSE 帧。"""
    return sse_frame(evt["type"], **{k: v for k, v in evt.items() if k != "type"})


def _serialize_tool_input(tool_input: Any, *, redact: bool = False) -> str:
    """`tool_start` 的 input 序列化；插件工具可先递归脱敏。"""
    if not tool_input:
        return ""
    value = _redact_tool_value(tool_input) if redact else tool_input
    try:
        return json.dumps(value, ensure_ascii=False)
    except (TypeError, ValueError):
        return redact_credentials(value) if redact else str(value)


def wire_call_fields(metadata: Mapping[str, Any], tool: str, serialized_input: str, *, redact: bool) -> dict[str, str]:
    """`tool_start` 的 ``wire_name`` / ``wire_args``：模型原样发出的调用，前端没收到流式参数时据此落库。

    与 tool / input 相同（没有改写过）时不发，大参数不必重复一份；插件工具与 input 一样先脱敏
    （执行用的是原文，脱敏真改动了参数时这一轮落库与轮内不同，见 ``note_redacted_call``）。
    """
    wire = metadata.get(WIRE_CALL_METADATA_KEY)
    if not isinstance(wire, Mapping):
        return {}
    name = str(wire.get("name") or "")
    args = wire.get("args") if isinstance(wire.get("args"), Mapping) else {}
    if redact:
        note_redacted_call(metadata.get("tool_call_id"), tool, args)
    try:
        wire_args = json.dumps(_redact_tool_value(args) if redact else args, ensure_ascii=False) if args else ""
    except (TypeError, ValueError):
        return {}
    if not name or (name == tool and wire_args == serialized_input):
        return {}
    return {"wire_name": name, "wire_args": wire_args}


def tool_result_reminder_fields(payload: dict[str, Any], plugin_tools: frozenset[str] | set[str]) -> dict[str, Any]:
    """`tool_result_reminder` 帧字段；``model_content`` 会落库，插件工具先脱敏，不让凭据进存储。"""
    fields: dict[str, Any] = {
        "call_id": str(payload.get("call_id") or ""),
        "reminder": str(payload.get("reminder") or ""),
        "definition_state": payload.get("definition_state"),
    }
    model_content = payload.get("model_content")
    if isinstance(model_content, str) and model_content:
        if str(payload.get("tool") or "") in plugin_tools:
            model_content = _sanitize_tool_output(model_content)
        fields["model_content"] = model_content
    image_injection = payload.get(IMAGE_INJECTION_META_KEY)
    if isinstance(image_injection, Mapping):
        fields[IMAGE_INJECTION_META_KEY] = dict(image_injection)
    return fields


def _truncate_tool_output(raw: str, *, escape_rules: bool = True) -> str:
    """工具输出进事件流（随后落库、回放）的出口：剥掉 NUL、转义规则刷新标签，与 ToolMessage 一致，再截断。

    ``escape_rules=False`` 用于未执行调用的回执：回执由系统写出、ToolMessage 本身不转义
    （见 ``tool_execution._run_one_inner``），其中的 ``<refreshed_project_instructions>`` 块是真块；
    这里再转义一次，落库回放的字节就和轮内发给模型的不同，下一轮缓存前缀断开。
    """
    raw = _model_visible_output(raw, escape_rules=escape_rules)
    if len(raw) <= _TOOL_OUTPUT_MAX_CHARS:
        return raw
    return raw[:_TOOL_OUTPUT_MAX_CHARS] + f"\n... [输出已截断，原始长度 {len(raw)} 字符]"


def _model_visible_output(raw: str, *, escape_rules: bool) -> str:
    raw = strip_nul(raw)
    return escape_rule_tags(raw) if escape_rules else raw


def tool_result_output_fields(raw: str, *, escape_rules: bool = True) -> dict[str, str]:
    """`tool_result` 帧的 ``output``，单条超限时再带 ``model_content``（模型看到的单条截断版）。

    ``output`` 在流层另按 100k 截断，超过的那段回放无从重算单条截断的尾部；以前只靠随后的
    ``tool_result_reminder`` 帧补 ``model_content``，那一帧丢了回放就与轮内不同。这里随结果帧
    直接带上；本批预算再裁剪时 reminder 帧带的那份覆盖它（预算需要同批其他结果，流层算不出）。

    要原样透传的 Skill 结果（Q279）不超过 ``SKILL_MARKER_MAX_BYTES``，远小于这里的两个上限，走同一规则也逐字不变
    （不变量测试守着）；其余 Skill 结果与普通工具一样截断。
    """
    visible = _model_visible_output(raw, escape_rules=escape_rules)
    fields = {"output": _truncate_tool_output(raw, escape_rules=escape_rules)}
    if len(visible) > MAX_SINGLE_TOOL_RESULT_CHARS:
        fields["model_content"] = truncate_tool_result(visible)
    return fields
