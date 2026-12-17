"""压缩前后「整段上下文」的 token 口径：固定开销（system + 工具定义）+ 消息估算。

节点入口的用量（真实 usage 锚点 + 新消息估算）含 system 与工具定义，压缩只改消息；用它减去消息估算得到
固定开销，换入 / 同步压缩后的用量 = 固定开销 + 新消息的估算。切点预算、硬线判断与摘要卡片的前后数字
都走这里，三条路径（轮内换入、轮后送达、同步压缩）同一口径。

消息估算都乘会话校准比例 *ratio*（``token_calibration``）：只按 3 字符 / token 估中文会低估约 2.7 倍，
低估量会全部变成虚高的固定开销。默认比例下与只按字符估算的旧口径一致。
"""

from __future__ import annotations

from collections.abc import Sequence

from app.agent.context.config import TOKEN_ESTIMATE_DEFAULT_RATIO
from app.agent.context.tokens import scaled_estimate_tokens
from app.primitives.messages import BaseMessage


def fixed_overhead_tokens(
    context_tokens: int | None,
    messages: Sequence[BaseMessage],
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> int:
    """整段用量里消息之外的部分；没有可靠用量（``None`` / 非正）或用量低于消息估算时为 0。"""
    if context_tokens is None or context_tokens <= 0:
        return 0
    return max(0, int(context_tokens) - scaled_estimate_tokens(list(messages), ratio))


def summed_message_tokens(messages: Sequence[BaseMessage], ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO) -> int:
    """逐条估算再求和，与 ``compact_cut.select_cut`` 累加尾部的口径一致（整段一起估算时取整方式不同）。"""
    return sum(scaled_estimate_tokens([message], ratio) for message in messages)


def calibration_diagnostics(
    context_tokens_before: int | None,
    messages_before: Sequence[BaseMessage] | None,
    ratio: float,
) -> dict[str, int | float]:
    """压缩审计里按请求核对估算口径：校准比例、被压缩历史校准前后的估算与由此得出的固定开销。"""
    fields: dict[str, int | float] = {"token_estimate_ratio": round(ratio, 4)}
    if messages_before is not None:
        fields["messages_estimate_raw"] = scaled_estimate_tokens(list(messages_before))
        fields["messages_estimate_calibrated"] = scaled_estimate_tokens(list(messages_before), ratio)
        fields["fixed_overhead_tokens"] = fixed_overhead_tokens(context_tokens_before, messages_before, ratio)
    return fields


def context_tokens_after(
    context_tokens_before: int | None,
    messages_before: Sequence[BaseMessage],
    messages_after: Sequence[BaseMessage],
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
) -> int:
    """压缩后的整段用量：压缩前的固定开销 + 压缩后消息的估算。"""
    overhead = fixed_overhead_tokens(context_tokens_before, messages_before, ratio)
    return overhead + scaled_estimate_tokens(list(messages_after), ratio)
