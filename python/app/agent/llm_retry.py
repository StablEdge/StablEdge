"""LLM 调用守护:瞬时错误自动重试(问题 1B)。

dev 实测故障形态(见 docs/review-logs 对应条目):Claude 阻塞式 tool_use 长静默
触发上游 ReadTimeout 后,旧实现在 agent 节点伪造一条不可见的 AIMessage 静默终
结任务,用户被迫手动发「你弄完了吗?」催续。本模块把「LLM 调用失败」收敛为
单一守护入口:

- ``classify_llm_error``:瞬时(超时/断连/网关 5xx)与非瞬时错误的单点分类
  (强制性要求 §九 E1/E3:错误码集中、仅瞬时错误重试);
- ``ainvoke_with_retry``:按退避序列原样重发,每次重试 dispatch ``llm_retry``
  自定义事件(stream_routes → SSE → 前端可观测条目),重试耗尽原样抛出,由
  stream_routes 的 ``error`` 帧兜底可见——绝不伪造正常完成。

「恢复」不只看没抛异常：每次结果都按 ``raise_if_result_tool_calls_incomplete`` 复核，工具调用仍为空参数
或缺必需字段就仍算失败；连续 ``MISSING_ARGS_STOP_AFTER`` 次都是这类失败（不论哪个工具）就不再原样
重发——2026-11-13 现场重试后 text_file({}) 变成 terminal({})，却被记成「recovered after 1 retries」。
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

import httpx

from app.agent.constants import (
    CUSTOM_EVENT_LLM_RETRY,
    IDENTICAL_TRUNCATION_STOP_AFTER,
    LLM_RETRY_BACKOFF_SECONDS,
    MISSING_ARGS_STOP_AFTER,
    RETRYABLE_ERROR_MARKERS,
    TRUNCATION_REPAIR_MARKERS,
)
from app.agent.context.audit import record_llm_retry
from app.agent.eventbus.dispatch import dispatch
from app.agent.llm_attempt_policy import CodeRetryBudget, emit_attempt_retract
from app.agent.llm_retry_codes import AUTO_RETRYABLE_DAB_CODES as _AUTO_RETRYABLE_DAB_CODES
from app.agent.network_wait import is_network_transport_error, wait_for_network
from app.agent.rate_limit_types import RateLimitAction, RateLimitPolicy
from app.llm.core.errors import was_internal_retried
from app.llm.proxy.errors import NON_RETRYABLE_ERROR_CODES, BackendProxyHttpError
from app.llm.proxy.tool_call_guard import (
    is_missing_args_failure,
    raise_if_result_tool_calls_incomplete,
    truncation_signature,
)

logger = logging.getLogger(__name__)

T = TypeVar("T")


class LLMRetryExhausted(RuntimeError):
    """主模型瞬时错误已耗尽重试预算的结构化异常。"""

    def __init__(
        self,
        cause: BaseException,
        *,
        source: str,
        thread_id: str,
        model_key: str,
        retries: int,
    ) -> None:
        super().__init__(str(cause))
        self.source = source
        self.thread_id = thread_id
        self.model_key = model_key
        self.retries = retries
        self.error_type = type(cause).__name__


# 类型级判定优先于文本特征:httpx 传输层异常与 asyncio 超时一定是瞬时错误。
_RETRYABLE_EXCEPTION_TYPES: tuple[type[BaseException], ...] = (
    httpx.TimeoutException,
    httpx.TransportError,
    asyncio.TimeoutError,
)

# 结构化信封路径的自动重试白名单 `_AUTO_RETRYABLE_DAB_CODES` 见 `llm_retry_codes`（单一真源）。


def classify_llm_error(exc: BaseException) -> bool:
    """True = 瞬时错误(超时/断连/网关 5xx),原样重发有意义。

    先按异常类型匹配(httpx 传输层 / asyncio 超时),再对
    ``type(exc).__name__ + str(exc)`` 做小写子串匹配
    (``RETRYABLE_ERROR_MARKERS``)——覆盖 DAB SSE error 帧被 proxy 包装成
    ``RuntimeError("Backend LLM error: ...")`` 后只剩文本可判的场景。
    """
    # 409 可能是 Harness/CAS/Prompt Cache/配额权限冲突。即使 detail 恰好含
    # "gateway"/"disconnect" 等瞬时错误关键词，也禁止进入通用原样重放。
    # Prompt Cache 的一次性 epoch 自愈需要把新 epoch 持久回 graph/Host，当前
    # proxy 层做不到；安全优先，统一透传而不自动重试。
    current: BaseException | None = exc
    seen: set[int] = set()
    saw_backend_error = False
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            saw_backend_error = True
            if current.status == 409:
                return False
            # DAB 稳定信封的 retryable 是唯一重试依据；缺失时 fail-closed。
            return current.info.retryable is True and (current.info.code or "") in _AUTO_RETRYABLE_DAB_CODES
        # 防御第三方包装器只保留 message、丢失具体异常类型的路径。限定到本
        # proxy 的稳定前缀，避免把普通正文中的数字 409 误判成协议状态。
        if "backend llm http 409:" in str(current).lower():
            return False
        current = current.__cause__ or current.__context__
    if saw_backend_error:
        return False
    if isinstance(exc, _RETRYABLE_EXCEPTION_TYPES):
        return True
    text = f"{type(exc).__name__} {exc}".lower()
    # 兼容只保留字符串的旧包装器，但仅识别稳定错误码，不按自然语言猜测。
    if any(code in text for code in NON_RETRYABLE_ERROR_CODES):
        return False
    return any(marker in text for marker in RETRYABLE_ERROR_MARKERS)


def classify_truncation_repairable(exc: BaseException) -> bool:
    """True = 输出截断类失败（max_tokens_truncated / incomplete_tool_call），
    原样重发无效或已重试耗尽，应进入"分块纠偏"路径（agent_node 注入
    ``CHUNKED_WRITE_REPAIR_PROMPT`` 后重发）而不是普通重试。"""
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            return (current.info.code or "").lower() == "max_tokens_truncated"
        current = current.__cause__ or current.__context__
    text = f"{type(exc).__name__} {exc}".lower()
    return any(marker in text for marker in TRUNCATION_REPAIR_MARKERS)


async def _emit_retry_event(payload: dict[str, Any], config: Any) -> None:
    """发一帧 ``llm_retry``；``dispatch`` 失败静默(可观测性事件不能影响主对话流)。"""
    await dispatch(CUSTOM_EVENT_LLM_RETRY, payload)


async def ainvoke_with_retry(
    invoke: Callable[[], Awaitable[T]],
    *,
    source: str,
    config: Any = None,
    thread_id: str = "",
    model_key: str = "",
    backoff: tuple[float, ...] | None = None,
    structured_exhaustion: bool = False,
    network_wait: bool = False,
    rate_limit: RateLimitPolicy | None = None,
    on_retry: Callable[[dict[str, Any]], None] | None = None,
) -> T:
    """执行一次 LLM 调用,瞬时错误按退避序列自动重试。

    :param invoke: 无参协程工厂,每次重试重新调用(state 不变,原样重发)。
    :param source: 调用来源(``RETRY_SOURCE_*``),前端文案与审计分流用。
    :param config: LangGraph RunnableConfig,custom event 路由需要显式透传。
    :param thread_id: 审计/日志关联键。
    :param model_key: 审计/日志关联键。
    :param backoff: 退避序列(失败后到下次重试的等待秒数),``len`` 即重试次数。
        缺省用主回答预算 ``LLM_RETRY_BACKOFF_SECONDS``(向后兼容);harness 辅助
        节点传 ``HARNESS_AUX_RETRY_BACKOFF_SECONDS``(空元组 = 0 次重试快失败),
        与主回答解耦——见 2026-06-15 复盘:辅助节点确定性 502 不应走可见退避。
    :param network_wait: True 时传输层连接失败先探测本机是否断网,断网则进入网络轮询
        (``network_wait.wait_for_network``),恢复后原样重发且不计入重试次数。
    :param rate_limit: 带兜底切换的主请求传入的限流处置策略:限流失败不走长退避,
        按策略短等一次(不计入重试次数)或立即上抛交给切换;策略判为无候选时仍按退避重试。
    :param on_retry: 每次决定重试时以 ``llm_retry`` 同形 payload 同步回调。不在 LangGraph 里运行的
        调用方(Plan 流)收不到 custom event,靠它自己把重试进度发成 SSE 帧。
    :raises: 非瞬时错误立即抛出;瞬时错误重试耗尽后抛出最后一次异常。连续
        ``IDENTICAL_TRUNCATION_STOP_AFTER`` 次截断在同一处时视同耗尽（原样重发必然再断）。
        ``DAB_CODE_RETRY_CAPS`` 里的码按码单独封顶（如 UPSTREAM_TOOL_CALL_INVALID 只重试一次）。
        结果里的工具调用参数为空或缺必需字段时抛 ``IncompleteToolCallError``，与流式 done 边界同一条路；
        连续 ``MISSING_ARGS_STOP_AFTER`` 次这类失败视同耗尽。
    """
    backoff_seconds = LLM_RETRY_BACKOFF_SECONDS if backoff is None else backoff
    max_retries = len(backoff_seconds)
    code_budget = CodeRetryBudget(max_retries)
    retries_done = 0
    started = time.monotonic()
    last_truncation: tuple[str, int] | None = None
    identical_truncations = 0
    missing_args_streak, internal_retry_charged = 0, False
    while True:
        try:
            result = await invoke()
            raise_if_result_tool_calls_incomplete(result)
        except Exception as exc:
            if (
                network_wait
                and is_network_transport_error(exc)
                and await wait_for_network(exc, source=source, config=config)
            ):
                continue
            retryable = classify_llm_error(exc)
            await emit_attempt_retract(exc, config)  # 作废这次尝试：重试前 / 最终失败前都先撤回已外发的段
            truncation = truncation_signature(exc)
            identical_truncations = identical_truncations + 1 if truncation and truncation == last_truncation else 1
            last_truncation = truncation
            missing_args_streak = missing_args_streak + 1 if is_missing_args_failure(exc) else 0
            if not internal_retry_charged and was_internal_retried(exc):  # 本地核心已在内部重试过：每次调用只扣一次
                internal_retry_charged, retries_done = True, retries_done + 1
            exhausted = (
                code_budget.exhausted(exc)
                or retries_done >= max_retries
                or (truncation is not None and identical_truncations >= IDENTICAL_TRUNCATION_STOP_AFTER)
                or missing_args_streak >= MISSING_ARGS_STOP_AFTER
            )
            logger.warning(
                "LLM call failed (source=%s thread=%s model=%s retry=%d/%d retryable=%s elapsed=%.1fs): %r",
                source,
                thread_id,
                model_key,
                retries_done,
                max_retries,
                retryable,
                time.monotonic() - started,
                exc,
            )
            if not retryable or exhausted:
                record_llm_retry(
                    thread_id=thread_id,
                    source=source,
                    model_key=model_key,
                    retries=retries_done,
                    success=False,
                    error_type=type(exc).__name__,
                    error_text=str(exc),
                )
                if retryable and exhausted and structured_exhaustion:
                    raise LLMRetryExhausted(
                        exc,
                        source=source,
                        thread_id=thread_id,
                        model_key=model_key,
                        retries=retries_done,
                    ) from exc
                raise
            verdict = await rate_limit.verdict(exc) if rate_limit is not None else None
            if verdict is not None and verdict.action is RateLimitAction.SWITCH:
                logger.warning(
                    "LLM rate limited (source=%s model=%s); handing off to model failover", source, model_key
                )
                raise
            if verdict is not None and verdict.action is RateLimitAction.WAIT:
                # 按 Retry-After 短等不占退避预算：次数由策略自己封顶。
                delay = verdict.delay_seconds
                attempt = retries_done + 1
            else:
                delay = backoff_seconds[retries_done]
                retries_done += 1
                attempt = retries_done
            retry_payload = {
                "source": source,
                "attempt": attempt,
                "max_attempts": code_budget.max_attempts(exc, attempt),
                "delay_seconds": delay,
                "error_type": type(exc).__name__,
                "message": str(exc)[:300],
            }
            await _emit_retry_event(retry_payload, config)
            if on_retry is not None:
                on_retry(retry_payload)
            await asyncio.sleep(delay)
            continue
        if retries_done:
            logger.info(
                "LLM call recovered after %d retries (source=%s thread=%s model=%s)",
                retries_done,
                source,
                thread_id,
                model_key,
            )
            record_llm_retry(
                thread_id=thread_id,
                source=source,
                model_key=model_key,
                retries=retries_done,
                success=True,
            )
        return result
