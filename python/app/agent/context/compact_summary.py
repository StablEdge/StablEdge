"""压缩摘要请求：准备摘要输入、发出请求（主请求前缀优先、独立请求兜底）、记录用量。

同步压缩（``compact.compact_conversation``）与后台压缩（``background_compact``）共用；
请求失败一律抛出，降级与丢弃由调用方决定。
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
from dataclasses import dataclass, field
from typing import Any

from app.agent.constants import RETRY_SOURCE_COMPACT
from app.agent.context.cache_boundary import (
    bind_cache_decision,
    build_cache_snapshot,
    cache_boundary_coordinator,
    cache_namespace_fingerprint,
    instruction_snapshot_fingerprint,
)
from app.agent.context.cache_metadata import fingerprint
from app.agent.context.compact_main_prefix import MainPrefixRequest, response_text, summarize_with_main_prefix
from app.agent.context.compact_skill_retry import send_withholding_skill_results
from app.agent.context.compact_summary_budget import SummaryPlan, full_plan
from app.agent.context.compact_summary_text import main_prefix_plan, with_prior_restored
from app.agent.context.config import (
    COMPACT_LLM_TIMEOUT_SECONDS,
    SUMMARY_REQUEST_MAX_MESSAGES,
    TOKEN_ESTIMATE_DEFAULT_RATIO,
    summary_request_char_budget,
)
from app.agent.context.microcompact import microcompact_history
from app.agent.context.prompt import get_compact_prompt
from app.agent.context.token_calibration import resolve_ratio
from app.agent.context.tokens import context_tokens_from_usage
from app.agent.context.tool_turns import pairing_log_fields, repair_pairing, trim_to_budget
from app.agent.context.usage_log import CALL_KIND_COMPACT, record_call_usage
from app.agent.eventbus.constants import (
    META_SUBAGENT_CAPABILITY,
    META_SUBAGENT_INSTANCE_ID,
    META_WORKER_ID,
    SCOPE_HIDDEN,
)
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.names import CUSTOM_EVENT_USAGE_UPDATE
from app.agent.eventbus.scope import run_scope
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.services.tool_call_utils import extract_usage
from app.agent.slot_effort import thinking_params
from app.llm.engine import LLMEngine
from app.llm.model_catalog import thinking_caps_of
from app.llm.proxy.context import REQUEST_PURPOSE_COMPACTION_SUMMARY, current_conversation_id
from app.primitives.messages import BaseMessage, HumanMessage, SystemMessage
from app.runtime.context import current_thread_id

logger = logging.getLogger(__name__)

# 摘要走的是哪条路，只进日志与压缩审计的 diagnostics。
SUMMARY_PATH_MAIN_PREFIX = "main_prefix"
SUMMARY_PATH_STANDALONE = "standalone"
# 摘要请求跑在 agent 节点里、在主流总线上：不包隐藏 scope 的话它的流式分片会被当成助手正文
# 外发，摘要明文先闪现在对话里、压缩完成后又被前端删掉。这个名字作隐藏 scope 的名字（旧测试的 LC 标签同名）。
COMPACT_SUMMARY_RUN_TAG = "stabledge:compaction_summary"
_DEFAULT_CACHE_NAMESPACE = "conversation"

#: 需要在压缩请求前剥掉的图片块类型：`image` 是当前 message_builder /
#: image_injection 生成的原生块，`image_url` 是旧 OpenAI 风格块。只剥后者曾让
#: 摘要请求把整批 base64 原样带上，压缩本身反而先撑爆上下文。
_IMAGE_BLOCK_TYPES: frozenset[str] = frozenset({"image", "image_url"})


@dataclass(frozen=True)
class SummaryInput:
    #: 脱水后的完整历史；同步压缩失败时据此保守降级。
    micro_messages: list[BaseMessage]
    #: 独立摘要请求要发的历史（去图、按预算裁剪、修好配对）。
    prep: list[BaseMessage]
    char_budget: int
    dehydrated: int


@dataclass(frozen=True)
class SummaryCall:
    """一次摘要请求的身份与选项。"""

    model_id: str
    context_window: int
    tokens_before: int
    thread_id: str
    turn: int = 0
    #: 子代理身份字段（worker_id / capability 等），随 usage 事件外发。
    event_fields: dict[str, str] = field(default_factory=dict)
    config: Any = None
    main_prefix: MainPrefixRequest | None = None
    #: 后台压缩的切点说明，只加在主前缀请求里；独立请求本就只发切点之前的历史。
    cut_note: str = ""
    #: ``None`` 走默认守护重试；后台压缩传空序列，瞬时错误直接放弃。
    retry_backoff: tuple[float, ...] | None = None
    #: 会话的思考开关与档位：独立摘要请求按主对话同一组参数 bind（主前缀路径沿用主请求，已经 bind 过）。
    enable_thinking: bool = True
    reasoning_effort: str | None = None
    #: 会话的字符估算校准比例（``token_calibration``）：压缩前后整段用量都按它换算。
    estimate_ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO
    #: 主前缀请求已截到切点时，这段前缀的整段用量（含 system 与工具）；``fits_main_prefix`` 按它判断，``None`` 按 ``tokens_before``。
    main_prefix_tokens: int | None = None
    #: 摘要写法与目标长度（``compact_summary_text.plan_for_history``）；``None`` 按窗口预算写全量。
    plan: SummaryPlan | None = None

    @property
    def capability(self) -> str | None:
        return self.event_fields.get("capability")

    @property
    def summary_plan(self) -> SummaryPlan:
        return self.plan if self.plan is not None else full_plan(self.context_window)


@dataclass(frozen=True)
class SummaryReply:
    raw_text: str
    path: str
    #: 实际发出的那条请求所用的写法（旧摘要被裁掉时已降级），拼接摘要按它来。
    plan: SummaryPlan | None = None


def _subagent_fields(state: dict[str, Any], config: Any = None) -> dict[str, str]:
    metadata = config.get("metadata") if isinstance(config, dict) else None
    metadata = metadata if isinstance(metadata, dict) else {}

    def _value(key: str) -> str:
        return str(state.get(key) or metadata.get(key) or "")

    worker_id = _value(META_WORKER_ID)
    instance_thread_id = _value(META_SUBAGENT_INSTANCE_ID)
    if not (worker_id or instance_thread_id):
        return {}
    return {
        "worker_id": worker_id,
        "instance_thread_id": instance_thread_id,
        "role": "subagent",
        "capability": _value(META_SUBAGENT_CAPABILITY).strip().lower(),
    }


def summary_call_for(
    state: dict[str, Any],
    *,
    model_id: str,
    context_window: int,
    tokens_before: int,
    config: Any = None,
    main_prefix: MainPrefixRequest | None = None,
) -> SummaryCall:
    """按会话 / 子代理身份组装一次摘要请求；后台压缩在此基础上补切点说明与重试预算。"""
    subagent_fields = _subagent_fields(state, config)
    effort = state.get("reasoning_effort")
    thread_id = subagent_fields.get("instance_thread_id") or current_thread_id.get() or ""
    return SummaryCall(
        enable_thinking=state.get("enable_thinking", True) is not False,
        reasoning_effort=str(effort) if effort else None,
        model_id=model_id,
        context_window=context_window,
        tokens_before=tokens_before,
        thread_id=thread_id,
        turn=int(state.get("iteration", 0) or 0),
        event_fields=subagent_fields,
        config=config,
        main_prefix=main_prefix,
        estimate_ratio=resolve_ratio(state, model_id, thread_id),
    )


def _is_image_block(block: object) -> bool:
    return isinstance(block, dict) and block.get("type") in _IMAGE_BLOCK_TYPES


def strip_images_from_messages(messages: list[BaseMessage]) -> list[BaseMessage]:
    """Remove image content blocks (native `image` and legacy `image_url`) before summarizing."""
    stripped: list[BaseMessage] = []
    for msg in messages:
        if isinstance(msg.content, list):
            if not any(_is_image_block(block) for block in msg.content):
                stripped.append(msg)
                continue
            new_content = [block for block in msg.content if not _is_image_block(block)]
            if not new_content:
                new_content = [{"type": "text", "text": "[image content removed]"}]
            clone = msg.copy()
            clone.content = new_content
            stripped.append(clone)
        else:
            stripped.append(msg)
    return stripped


def prepare_summary_input(
    messages: list[BaseMessage],
    context_window: int,
    *,
    thread_id: str,
    model_id: str,
) -> SummaryInput:
    """脱水超大工具结果、去图、按整回合裁进预算，并在发送前修好工具配对。"""
    char_budget = summary_request_char_budget(context_window)
    micro_messages, dehydrated = microcompact_history(messages)
    prep = strip_images_from_messages(micro_messages)
    prep = trim_to_budget(prep, max_chars=char_budget, max_messages=SUMMARY_REQUEST_MAX_MESSAGES).messages
    # 摘要请求是一次真实上游调用，破损历史必须先按回合修好再发，不能原样重试。
    prep, pairing = repair_pairing(prep)
    if not pairing.ok:
        logger.warning(
            "Repaired tool pairing before compaction summary request | thread=%s model=%s %s",
            thread_id,
            model_id,
            pairing_log_fields(pairing),
        )
    return SummaryInput(micro_messages=micro_messages, prep=prep, char_budget=char_budget, dehydrated=dehydrated)


def summary_request_messages(
    inp: SummaryInput, capability: str | None, plan: SummaryPlan | None = None
) -> list[BaseMessage]:
    """独立摘要请求的完整消息列表。"""
    sys_prompt, user_prompt = get_compact_prompt(capability, plan)
    return [SystemMessage(content=sys_prompt), *inp.prep, HumanMessage(content=user_prompt)]


def standalone_plan_and_input(inp: SummaryInput, call: SummaryCall) -> tuple[SummaryPlan, SummaryInput]:
    """独立请求按预算裁掉了开头的旧摘要时降级为合并并把它放回开头（``with_prior_restored``）。"""
    plan, prep = with_prior_restored(call.summary_plan, list(inp.prep), call.context_window)
    return plan, inp if prep == inp.prep else dataclasses.replace(inp, prep=prep)


async def _request_standalone(inp: SummaryInput, engine: LLMEngine, call: SummaryCall, plan: SummaryPlan) -> Any:
    summary_messages = summary_request_messages(inp, call.capability, plan)
    thinking = thinking_params(call.enable_thinking, call.reasoning_effort, caps=thinking_caps_of(call.model_id))
    llm = await engine.get_model(call.model_id)
    if thinking:
        llm = llm.bind(**thinking)

    async def _invoke_summary() -> Any:
        # 每次尝试单独计超时；超时抛 asyncio.TimeoutError → 守护重试器按瞬时错误退避重发。
        async with asyncio.timeout(COMPACT_LLM_TIMEOUT_SECONDS):
            with run_scope(SCOPE_HIDDEN, COMPACT_SUMMARY_RUN_TAG, hidden=True):
                return await llm.ainvoke(summary_messages)

    # Compact 不继承业务 AGENTS/Memory；child 状态不落 Host，因此完整结构
    # fingerprint 进入 namespace，确保重启后不会复用不兼容前缀。
    snapshot = build_cache_snapshot(
        system_content=summary_messages[0].content,
        tools=[],
        messages=summary_messages[1:],
        model_key=call.model_id,
        request_options=dict(thinking),
        scope_fingerprint=fingerprint({"role": REQUEST_PURPOSE_COMPACTION_SUMMARY}),
        instruction_fingerprint=instruction_snapshot_fingerprint(),
        mode_signature=REQUEST_PURPOSE_COMPACTION_SUMMARY,
    )
    base = current_conversation_id.get() or _DEFAULT_CACHE_NAMESPACE
    decision = cache_boundary_coordinator.decide(
        namespace=f"{base}:compact:cache:{cache_namespace_fingerprint(snapshot)[7:]}",
        current_epoch=1,
        previous_snapshot=None,
        current_snapshot=snapshot,
        role=REQUEST_PURPOSE_COMPACTION_SUMMARY,
    )
    with bind_cache_decision(decision, purpose=REQUEST_PURPOSE_COMPACTION_SUMMARY):
        return await ainvoke_with_retry(
            _invoke_summary,
            source=RETRY_SOURCE_COMPACT,
            config=call.config,
            thread_id=call.thread_id,
            model_key=call.model_id,
            backoff=call.retry_backoff,
            structured_exhaustion=call.retry_backoff is not None,
        )


async def _record_usage(resp: Any, call: SummaryCall) -> None:
    usage = extract_usage(resp)
    # 压缩调用本身也是一次 LLM 返回，逐次落库（call_kind=compact）。
    record_call_usage(
        thread_id=call.thread_id,
        turn=call.turn,
        model_key=call.model_id,
        usage=usage,
        context_window=call.context_window,
        call_kind=CALL_KIND_COMPACT,
    )
    if not usage:
        return
    payload = {
        "context_tokens": context_tokens_from_usage(usage),
        "context_window": call.context_window,
        "model_key": call.model_id,
        "call_tokens": context_tokens_from_usage(usage),
        "role": CALL_KIND_COMPACT,
        **call.event_fields,
    }
    await dispatch(CUSTOM_EVENT_USAGE_UPDATE, payload)


async def request_summary(inp: SummaryInput, engine: LLMEngine, call: SummaryCall) -> SummaryReply:
    """先沿用主请求前缀求摘要，不可用再发独立摘要请求；失败抛出。"""
    resp = None
    path = SUMMARY_PATH_STANDALONE
    plan = call.summary_plan
    if call.main_prefix is not None:
        plan = main_prefix_plan(plan, call.main_prefix.wire_history, call.context_window)
        resp = await summarize_with_main_prefix(
            call.main_prefix,
            capability=call.capability,
            base_namespace=current_conversation_id.get() or _DEFAULT_CACHE_NAMESPACE,
            model_id=call.model_id,
            thread_id=call.thread_id,
            tokens_before=call.tokens_before if call.main_prefix_tokens is None else call.main_prefix_tokens,
            context_window=call.context_window,
            config=call.config,
            cut_note=call.cut_note,
            retry_backoff=call.retry_backoff,
            plan=plan,
        )
    if resp is not None:
        path = SUMMARY_PATH_MAIN_PREFIX
    else:
        plan, inp = standalone_plan_and_input(inp, call)
        # 主前缀被 DAB 拒收 Skill 结果时也会落到这里，换占位重发统一在独立请求上做（Q279-S6）。
        resp = await send_withholding_skill_results(inp, lambda i: _request_standalone(i, engine, call, plan))
    raw_text = response_text(resp)
    await _record_usage(resp, call)
    return SummaryReply(raw_text=raw_text, path=path, plan=plan)
