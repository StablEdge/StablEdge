"""DAB 响应解析：SSE 事件 → `ChatGenerationChunk`、done 边界的 tool_call 完整性校验、
usage 换算与 non-stream 响应转 `ChatResult`。

sync / async 两条流共用 `_iter_event_chunks`，tool_call 累加 / name 去重 / index 反查只在这里。
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from typing import Any

from app.agent.context.tokens import normalize_wire_usage
from app.primitives.messages import AIMessage, AIMessageChunk
from app.primitives.outputs import ChatGeneration, ChatGenerationChunk, ChatResult

from .context import note_revisions, note_skill_catalog_revision
from .errors import error_from_event
from .output_limit import done_boundary_chunks, stop_meta
from .quota import (
    accounting_pending_chunk_from_error,
    enterprise_quota_chunk_from_event,
    settlement_chunk_from_event,
)
from .required_tool_args import SchemaRequirements
from .skill_skipped import SKILL_SKIPPED_EVENT, skill_skipped_chunks, skipped_from_generate_data
from .tool_call import accumulate_stream_chunk, normalize_calls, parse_arguments
from .tool_call_guard import (
    INVALID_TOOL_ARGS_KWARG,
    REPAIRED_TOOL_ARGS_KWARG,
    raise_if_tool_calls_incomplete,
    repaired_tool_args,
)

# done 边界的 tool_call 完整性校验在 `tool_call_guard`；文案常量在此再导出，旧调用方沿用。
from .tool_call_guard import TOOL_CALL_INCOMPLETE_ERROR_MSG as TOOL_CALL_INCOMPLETE_ERROR_MSG

logger = logging.getLogger(__name__)

# `_iter_event_chunks` 在收到 backend 终止事件 `done` 时产出的哨兵；
# 调用方见到它即停止消费流（同步 break / 异步 break）。
_STREAM_DONE = object()

# 上游在**未发送 `done` 终止事件**的情况下关闭了流（TCP 断开 / DAB 进程退出 /
# nginx 截断 / provider 静默掉线等），`iter_lines()` / `aiter_lines()` 会正常耗
# 尽而非抛错。若不主动报错，残缺响应会被 LangChain 聚合成"成功"的 AIMessage，
# 绕过 `ainvoke_with_retry` 守卫静默终结任务——这正是 dev 实测"断链守卫不触发"
# 的根因。故循环结束仍未见 `done` 时抛出可重试错误，文案带 `upstream_disconnect`
# 标记（见 `app.agent.constants.RETRYABLE_ERROR_MARKERS`），让重试守卫把它归类为
# 瞬时错误并原样重发。用户主动取消走 `CancelledError`（在 `aiter_lines()` 处抛出，
# 不会落到本检查），故不会被误判为断链。
STREAM_INCOMPLETE_ERROR_MSG = "upstream_disconnect: stream ended without a terminating 'done' event"


def _usage_from_wire(container: dict[str, Any]) -> dict[str, Any] | None:
    """从 DAB 的 done 事件 / 非流式响应体取出规范 usage（``last_api_usage`` 形状）。

    单点委托 `normalize_wire_usage`：同时读 ``usage``（五个计数 + 口径标记）与
    ``charge.total_tokens``（企业计费的权威总量）。口径标记若不在 ``usage`` 里而在
    事件顶层，也一并接住。
    """
    return normalize_wire_usage(
        container.get("usage"),
        charge=container.get("charge"),
        flags_source=container,
    )


def _usage_metadata_from_canonical(usage: dict[str, Any]) -> dict[str, Any]:
    """把规范 usage 映射成 LangChain ``usage_metadata`` 形状。

    ``UsageMetadata`` 只有 input / output / total 与 details 四个槽位，口径标记
    放不进去；因此 ``usage_metadata`` 仅作 LangChain 生态兼容（回调、tracing），
    Sidecar 自己消费的是随同一 chunk 挂在 ``response_metadata["usage"]`` 上的
    完整规范 usage（见 `_usage_chunk`），`extract_usage` 优先取后者。

    细分落到 LangChain 约定的 ``input_token_details`` / ``output_token_details``：
      * ``cache_read`` / ``cache_creation`` ← ``cache_read_tokens`` /
        ``cache_creation_tokens``
      * ``reasoning`` ← ``reasoning_tokens``
    仅在非零时填充 details。
    """
    md: dict[str, Any] = {
        "input_tokens": int(usage.get("input_tokens") or 0),
        "output_tokens": int(usage.get("output_tokens") or 0),
        "total_tokens": int(usage.get("total_tokens") or 0),
    }
    input_details: dict[str, int] = {}
    cache_read = int(usage.get("cache_read_tokens") or 0)
    cache_creation = int(usage.get("cache_creation_tokens") or 0)
    reasoning = int(usage.get("reasoning_tokens") or 0)
    if cache_read:
        input_details["cache_read"] = cache_read
    if cache_creation:
        input_details["cache_creation"] = cache_creation
    if input_details:
        md["input_token_details"] = input_details
    if reasoning:
        md["output_token_details"] = {"reasoning": reasoning}
    return md


def _usage_chunk(usage: dict[str, Any]) -> ChatGenerationChunk:
    """承载真实 usage 的末帧 chunk：``usage_metadata`` 给 LangChain，
    ``response_metadata["usage"]`` 给 Sidecar 的 `extract_usage`（带口径标记与权威总量）。"""
    return ChatGenerationChunk(
        message=AIMessageChunk(
            content="",
            usage_metadata=_usage_metadata_from_canonical(usage),
            response_metadata={"usage": dict(usage)},
        )
    )


def _chat_result_from_generate_data(data: dict[str, Any]) -> ChatResult:
    """把 non-stream `/llm/chat` 的 JSON 响应转成 LangChain `ChatResult`。

    sync / async non-stream 共用，解析口径单点。
    """
    choices = data.get("choices") or []
    if choices:
        message = choices[0].get("message", {})
        content = message.get("content", "")
        tool_calls_raw = message.get("tool_calls")
        thinking_blocks = message.get("thinking_blocks")
    else:
        content = data.get("content", str(data))
        tool_calls_raw = None
        thinking_blocks = None

    additional_kwargs: dict[str, Any] = skipped_from_generate_data(data)  # DAB `skills_skipped`
    if thinking_blocks:
        # thinking_blocks 隐藏协议：保存供下一轮原样回发（见 stream done 分支）。
        additional_kwargs["thinking_blocks"] = thinking_blocks
    quota = data.get("quota")
    if isinstance(quota, dict):
        additional_kwargs["enterprise_quota"] = quota

    # 结束原因与流式 done 同一个键，续写层不分流式 / 非流式（P-040c）。
    ai_msg = AIMessage(content=content or "", additional_kwargs=additional_kwargs, response_metadata=stop_meta(data))
    usage = _usage_from_wire(data)
    if usage:
        ai_msg.usage_metadata = _usage_metadata_from_canonical(usage)
        ai_msg.response_metadata = {**(ai_msg.response_metadata or {}), "usage": dict(usage)}
    if tool_calls_raw:
        ai_msg.tool_calls = normalize_calls(
            [
                {
                    "id": tc.get("id") or "",
                    "name": (tc.get("function") or {}).get("name", ""),
                    "args": parse_arguments((tc.get("function") or {}).get("arguments", "{}")),
                }
                for tc in tool_calls_raw
                if isinstance(tc, dict)
            ]
        )

    return ChatResult(generations=[ChatGeneration(message=ai_msg)])


def _iter_event_chunks(
    event: dict[str, Any],
    tool_call_acc: dict[int, dict],
    schema_required: SchemaRequirements | None = None,
) -> Iterator[tuple[Any, str | None]]:
    """把单条解码后的 SSE 事件翻成 `(chunk, token_text)` 序列。

    sync / async 两条流共用本函数，让 tool_call 累加 / name 去重 / index 反查
    逻辑只存在一处。第二个元素是本分片的文本
    增量（tool_call / thinking / 终止 chunk 时为 `None`）。*schema_required* 是从本次请求 ``tools`` 推出的
    必需字段（``required_tool_args.required_fields_by_tool``），供 done 边界判定空参数 / 缺字段。

    - `done` 事件：（可选先产出 thinking_blocks chunk 后）产出
      `(_STREAM_DONE, None)`，调用方据此停止消费。
    - `error` 事件：抛 `RuntimeError`；唯一例外是 `USAGE_ACCOUNTING_UNAVAILABLE`
      （计费未落账、内容完整），产出 `usage_accounting_pending` 旁路 chunk 后按
      `done` 收尾。
    - 其它未知事件：不产出任何东西。
    """
    evt_type = event.get("type", "")
    if evt_type == "delta":
        delta = event.get("delta", "")
        tool_calls_delta = event.get("tool_calls")

        if tool_calls_delta:
            for tc in tool_calls_delta:
                tc_id = tc.get("id") or ""
                tc_name = tc.get("function", {}).get("name") or ""
                tc_args = tc.get("function", {}).get("arguments") or ""
                # P7 深度评审：缺 `index` 字段时不能裸 fallback 到 0，
                # 否则多个不同 tool_call 的 delta 会被错合并到同一槽位。
                # 优先使用 backend 提供的 index；缺失时按 id 在 acc 中
                # 反查（让同一 id 的多个 chunk 合到同一 idx）；都对不上
                # 时取 `max(acc.keys())+1` 作为新槽位。
                #
                # 决策依据（"宁拆勿错合"）：缺 id 缺 index 是病态输入
                # （OpenAI 协议在 streaming tool_calls 必带 index）。
                # 此时把每条 chunk 视作独立 tool_call 拆到新槽位，比
                # 沿用末尾 idx 续接更安全——后者会把两个不同 tool_call
                # 的 args 错合并成 JSON 拼接脏字符串，下游解析直接崩；
                # 前者会让 LangChain 收到多条带空字段的 tool_call，
                # 容易在上游对账时被识别。测试见
                # `test_tool_calls_missing_id_and_index_split_to_new_idx`。
                if "index" in tc:
                    idx = tc["index"]
                elif tc_id:
                    idx = next(
                        (k for k, v in tool_call_acc.items() if v.get("id") == tc_id),
                        (max(tool_call_acc.keys()) + 1) if tool_call_acc else 0,
                    )
                else:
                    idx = (max(tool_call_acc.keys()) + 1) if tool_call_acc else 0
                # 同一 tool_call 的 name 只在首帧下发。分片聚合
                # tool_call_chunks 时，`id` 等值会去重、但 `name` 会被
                # 字符串拼接（见 app.primitives._native.merge.merge_dicts：
                # id 等值跳过，name 落到字符串拼接分支，与 LC 1.7 一致）。
                # 部分后端会在前两帧重复 name，不去重就会
                # 聚合成 "file_createfile_create" 这类未知工具名，导致全部
                # 工具调用失败。args 仍逐帧下发，由分片聚合拼回完整 JSON。
                name_already_emitted = bool(tool_call_acc.get(idx, {}).get("name"))
                # 下发补过缺失值的片段：LangChain 聚合、前端展示与落库都用修复后的参数。
                tc_args = accumulate_stream_chunk(tool_call_acc, idx, tc_id, tc_name, tc_args)
                yield (
                    ChatGenerationChunk(
                        message=AIMessageChunk(
                            content="",
                            tool_call_chunks=[
                                {
                                    "index": idx,
                                    "id": tc_id or None,
                                    "name": None if name_already_emitted else (tc_name or None),
                                    "args": tc_args,
                                }
                            ],
                        )
                    ),
                    None,
                )

        if delta:
            chunk = ChatGenerationChunk(message=AIMessageChunk(content=delta))
            yield (chunk, delta)
    elif evt_type == "thinking":
        delta = event.get("delta", "")
        if delta:
            yield (
                ChatGenerationChunk(
                    message=AIMessageChunk(
                        content="",
                        additional_kwargs={"thinking": delta},
                    )
                ),
                None,
            )
    elif evt_type == SKILL_SKIPPED_EVENT:  # 企业 Skill 本轮已跳过：旁路透传，可在首帧前或紧贴收尾帧
        yield from skill_skipped_chunks(event)
    elif evt_type == "error":
        # unified 模式下 error 终止帧也可能带 `revisions`，与 done 帧同样记下。
        note_revisions(event.get("revisions"))
        exc = error_from_event(event)
        # 计费不阻塞服务：`USAGE_ACCOUNTING_UNAVAILABLE` 由 DAB 在模型输出**自然收尾**后
        # 代替 `done` 帧发出（用量已持久化到 outbox、后台补投），回答本身是完整的。若在
        # 这里照常 raise，整轮 agent 会被判失败：已经流出的工具调用不会执行、多步任务
        # 直接中断——这就是"计费延迟拖垮整个服务"。故按软终止处理：走与 `done` 相同的
        # tool_call 完整性校验，把"结算待确认"作为旁路 chunk 透传给 Host/前端，然后正常
        # 收尾。该错误码在 `NON_RETRYABLE_ERROR_CODES` 中，不会触发重发造成重复计费。
        pending_chunk = accounting_pending_chunk_from_error(exc)
        if pending_chunk is not None:
            yield from _args_report_chunks(tool_call_acc, None, schema_required)
            logger.warning(
                "LLM stream finished with usage accounting pending (settlement_event=%s)",
                getattr(getattr(exc, "info", None), "settlement_event_uuid", None) or "-",
            )
            yield (pending_chunk, None)
            yield (_STREAM_DONE, None)
            return
        raise exc
    elif evt_type == "done":
        # done ≠ 成功：先校验流式累加的 tool_call args 完整性，半截 JSON
        # 一律按可重试断链处理（见 TOOL_CALL_INCOMPLETE_ERROR_MSG 注释）；撞上输出上限的改按截断处理。
        yield from done_boundary_chunks(lambda: _args_report_chunks(tool_call_acc, event, schema_required), event)
        # 真实 usage 透传：DAB 在 done 事件回传 provider 真实 token（response
        # 的返回，非本地估算）。挂到末帧 chunk，LangChain 聚合后落到最终
        # AIMessage，供 extract_usage 取出作为 autocompact / 用量环的 token 锚点，
        # 替代字符估算。`charge.total_tokens` 与口径标记一并带上（见 `_usage_chunk`）。
        usage = _usage_from_wire(event)
        if usage:
            yield (_usage_chunk(usage), None)
        # AgentBackend 的权威 settlement 只做 schema + 本次 request_id 校验后
        # 原样挂入 chunk；Sidecar 不裁决状态，也不根据 done 自行推断。
        settlement_chunk = settlement_chunk_from_event(event)
        if settlement_chunk is not None:
            yield (settlement_chunk, None)
        quota_chunk = enterprise_quota_chunk_from_event(event)
        if quota_chunk is not None:
            yield (quota_chunk, None)
        # 企业目录修订号提示（api/03）：只记最大值，随请求收尾的 done 事件透传给 Host。
        note_skill_catalog_revision(event.get("skill_catalog_revision"))
        note_revisions(event.get("revisions"))
        # thinking_blocks 隐藏协议：backend 在 done 事件回传完整
        # thinking 块；存进 AIMessage.additional_kwargs 让下一轮
        # `_messages_to_dicts` 原样回发，规避 model-hub thinking 协议 400。
        thinking_blocks = event.get("thinking_blocks")
        if thinking_blocks:
            yield (
                ChatGenerationChunk(
                    message=AIMessageChunk(
                        content="",
                        additional_kwargs={"thinking_blocks": thinking_blocks},
                    )
                ),
                None,
            )
        yield (_STREAM_DONE, None)


def _args_report_chunks(
    tool_call_acc: dict[int, dict[str, Any]],
    event: dict[str, Any] | None,
    schema_required: SchemaRequirements | None = None,
) -> Iterator[tuple[Any, str | None]]:
    """收尾校验 tool_call 参数；不合法的调用与被补过值的调用挂到收尾 chunk 上，由 agent / 工具节点处理。"""
    extra: dict[str, Any] = {}
    if invalid := raise_if_tool_calls_incomplete(tool_call_acc, event, schema_required):
        extra[INVALID_TOOL_ARGS_KWARG] = invalid
    if repaired := repaired_tool_args(tool_call_acc):
        extra[REPAIRED_TOOL_ARGS_KWARG] = repaired
    if extra:
        yield (ChatGenerationChunk(message=AIMessageChunk(content="", additional_kwargs=extra)), None)


def _parse_sse_line(line: str) -> dict[str, Any] | None:
    """把一行 SSE wire 文本解析成事件 dict；非 `data:` 行 / 非法 JSON 返回 None。"""
    if not line.startswith("data: "):
        return None
    raw = line[6:]
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return None
