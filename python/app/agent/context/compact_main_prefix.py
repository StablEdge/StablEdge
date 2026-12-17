"""压缩摘要优先沿用主请求的前缀，命中主对话已建立的 prompt cache。

独立摘要请求（``compact.py`` 的原路径）换了 system、去掉了工具、还对历史做了脱水和裁剪，
与主对话的缓存前缀完全对不上，接近满窗口的历史全部按未命中计费。这里改为原样发出主对话
下一次要发的那份请求（同一 system、同一组工具、同一份 wire 历史、同样的思考参数），只在
末尾追加一条压缩指令；压缩指令是没有 body 的系统消息。

与上下文 Fork 同一套缓存规则（``docs/mode/上下文Fork设计.md``）：请求用自己的一次性
namespace 过 DAB 前缀守卫，免得把「主历史 + 压缩指令」登记成主对话的新基线；provider 缓存键
经 ``cache_affinity`` 指向主对话当前 epoch。

任何一步不成立（放不下、强制了工具选择、模型调了工具、返回空文本、非瞬时错误）都返回
``None``，调用方退回独立摘要请求，不计入压缩失败次数。瞬时错误重试耗尽则原样抛出。

带切点的整理（后台整理、硬线处的切点整理）只发切点之前的 wire 历史（``MainPrefixRequest.before``）：
切点之后的尾部会原样保留，不必进摘要请求；它仍是主请求的前缀，provider 前缀缓存照样命中，
``fits_main_prefix`` 也按这段前缀计，到硬线时才放得下。
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from app.agent.constants import RETRY_SOURCE_COMPACT
from app.agent.context.cache_boundary import (
    bind_cache_decision,
    build_cache_snapshot,
    cache_boundary_coordinator,
    cache_namespace_fingerprint,
    instruction_snapshot_fingerprint,
)
from app.agent.context.cache_metadata import fingerprint
from app.agent.context.config import COMPACT_LLM_TIMEOUT_SECONDS, MAIN_PREFIX_COMPACT_HEADROOM_TOKENS
from app.agent.context.prompt import get_compact_prompt
from app.agent.eventbus.constants import SCOPE_HIDDEN
from app.agent.eventbus.scope import run_scope
from app.agent.llm_retry import LLMRetryExhausted, ainvoke_with_retry
from app.llm.proxy.context import (
    REQUEST_PURPOSE_COMPACTION_SUMMARY,
    CacheAffinityBinding,
    current_cache_affinity,
)
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage

if TYPE_CHECKING:
    from app.agent.context.compact_summary_budget import SummaryPlan

logger = logging.getLogger(__name__)

#: 写在压缩指令最前：system 和工具都是主对话的，要先说清这一条不是用户的话、只能回文本。
MAIN_PREFIX_PREAMBLE = """\
This message comes from the system, not from the user: the conversation above is about to be \
compacted. Respond with text only. Do not call any tools — a tool call here is rejected and the \
compaction fails. Set aside the role and output rules above for this one reply and follow the \
instructions below instead."""

_TEXT_BLOCK_TYPE = "text"


@dataclass(frozen=True)
class MainPrefixRequest:
    """主对话下一次要发出的请求（``prepare_request`` 的产物），压缩时原样作为前缀。"""

    llm: Any
    system_content: str
    wire_history: list[BaseMessage]
    #: 主请求的 provider 缓存键身份；``None`` 表示不发 ``cache_affinity``（内容前缀仍可命中）。
    affinity_conversation_id: str | None
    affinity_epoch: int
    forced_tool_choice: bool = False

    def before(self, cut_message_id: str) -> tuple[MainPrefixRequest, list[BaseMessage]] | None:
        """切点之前的请求（wire 历史截到切点）与切点起的 wire 尾部；找不到切点、或截断会拆开工具回合时返回 ``None``。

        按 id 找切点：wire 历史在子代理目录处与 state 历史错位，下标对不上。
        """
        index = next(
            (
                i
                for i, message in enumerate(self.wire_history)
                if cut_message_id and isinstance(message, AIMessage) and message.id == cut_message_id
            ),
            None,
        )
        if index is None:
            return None
        prefix, tail = self.wire_history[:index], self.wire_history[index:]
        if splits_tool_turn(prefix, tail):
            logger.warning("Cut %s would split a tool turn; not truncating the main prefix", cut_message_id)
            return None
        return dataclasses.replace(self, wire_history=list(prefix)), list(tail)


def splits_tool_turn(prefix: Sequence[BaseMessage], tail: Sequence[BaseMessage]) -> bool:
    """尾部里有工具结果回应前缀里的工具调用：在这里截断，前缀末尾的调用就缺了结果。"""
    call_ids = {
        call.get("id") for message in prefix if isinstance(message, AIMessage) for call in message.tool_calls
    } - {None, ""}
    return any(isinstance(message, ToolMessage) and message.tool_call_id in call_ids for message in tail)


def fits_main_prefix(tokens_before: int, context_window: int) -> bool:
    return tokens_before + MAIN_PREFIX_COMPACT_HEADROOM_TOKENS <= context_window


def build_main_prefix_instruction(
    capability: str | None, cut_note: str = "", plan: SummaryPlan | None = None
) -> HumanMessage:
    """*cut_note* 非空时（后台压缩）标出只摘要切点之前的范围，紧跟在开场说明之后。

    *plan* 只改这条指令（写法与目标长度），前面的 system、工具与 wire 历史一字不动，主前缀缓存照常命中。
    """
    sys_prompt, user_prompt = get_compact_prompt(capability, plan)
    preamble = f"{MAIN_PREFIX_PREAMBLE}\n\n{cut_note}" if cut_note else MAIN_PREFIX_PREAMBLE
    return HumanMessage(content=f"{preamble}\n\n{sys_prompt}\n\n{user_prompt}")


def response_text(resp: Any) -> str:
    """回复里的正文；思考块等非文本块不算。"""
    content = getattr(resp, "content", "")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [
            str(block.get("text") or "")
            for block in content
            if isinstance(block, dict) and block.get("type") == _TEXT_BLOCK_TYPE
        ]
        parts += [block for block in content if isinstance(block, str)]
        return "".join(parts)
    return str(content or "")


def _usable(resp: Any) -> bool:
    if not isinstance(resp, AIMessage) or resp.tool_calls:
        return False
    return bool(response_text(resp).strip())


async def summarize_with_main_prefix(
    request: MainPrefixRequest,
    *,
    capability: str | None,
    base_namespace: str,
    model_id: str,
    thread_id: str,
    tokens_before: int,
    context_window: int,
    config: Any = None,
    cut_note: str = "",
    retry_backoff: tuple[float, ...] | None = None,
    plan: SummaryPlan | None = None,
) -> AIMessage | None:
    """沿用主请求前缀发出压缩请求；不可用或失败时返回 ``None``。

    *retry_backoff* 透传给守护重试器；``None`` 用默认预算，后台压缩传空序列不重试，
    瞬时错误以 ``LLMRetryExhausted`` 上抛。
    """
    if request.forced_tool_choice or not fits_main_prefix(tokens_before, context_window):
        return None
    instruction = build_main_prefix_instruction(capability, cut_note, plan)
    llm_messages = [SystemMessage(content=request.system_content), *request.wire_history, instruction]
    snapshot = build_cache_snapshot(
        system_content=request.system_content,
        tools=[],
        messages=[*request.wire_history, instruction],
        model_key=model_id,
        request_options={},
        scope_fingerprint=fingerprint({"role": REQUEST_PURPOSE_COMPACTION_SUMMARY}),
        instruction_fingerprint=instruction_snapshot_fingerprint(),
        mode_signature=REQUEST_PURPOSE_COMPACTION_SUMMARY,
    )
    namespace = f"{base_namespace}:compact:cache:{cache_namespace_fingerprint(snapshot)[7:]}"
    decision = cache_boundary_coordinator.decide(
        namespace=namespace,
        current_epoch=1,
        previous_snapshot=None,
        current_snapshot=snapshot,
        role=REQUEST_PURPOSE_COMPACTION_SUMMARY,
    )
    affinity = (
        CacheAffinityBinding(namespace, request.affinity_conversation_id, max(1, int(request.affinity_epoch)))
        if request.affinity_conversation_id
        else None
    )

    # 运行时 import（compact_summary 在模块级引用本模块）：同一个隐藏 scope 让流翻译层跳过摘要分片。
    from app.agent.context.compact_summary import COMPACT_SUMMARY_RUN_TAG

    async def _invoke() -> Any:
        async with asyncio.timeout(COMPACT_LLM_TIMEOUT_SECONDS):
            with run_scope(SCOPE_HIDDEN, COMPACT_SUMMARY_RUN_TAG, hidden=True):
                return await request.llm.ainvoke(llm_messages)

    affinity_token = current_cache_affinity.set(affinity)
    try:
        with bind_cache_decision(decision, purpose=REQUEST_PURPOSE_COMPACTION_SUMMARY):
            resp = await ainvoke_with_retry(
                _invoke,
                source=RETRY_SOURCE_COMPACT,
                config=config,
                thread_id=thread_id,
                model_key=model_id,
                backoff=retry_backoff,
                # 自定预算（后台压缩）时瞬时错误要上抛，不能被下面当成「退回独立请求」吞掉。
                structured_exhaustion=retry_backoff is not None,
            )
    except LLMRetryExhausted:
        # 瞬时错误已重试耗尽，独立摘要请求走同一上游，再试一遍只会把等待翻倍；交给压缩失败路径。
        raise
    except Exception as exc:
        logger.warning(
            "Main-prefix compaction failed, falling back to standalone summary | thread=%s model=%s error=%s",
            thread_id,
            model_id,
            type(exc).__name__,
        )
        return None
    finally:
        current_cache_affinity.reset(affinity_token)
    if not _usable(resp):
        logger.warning(
            "Main-prefix compaction returned no usable summary (tool_calls=%d), falling back | thread=%s",
            len(getattr(resp, "tool_calls", None) or []),
            thread_id,
        )
        return None
    return resp
