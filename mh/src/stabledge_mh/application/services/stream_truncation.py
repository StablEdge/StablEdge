"""客户端中途断开(stop / 断线)或上游中途截断时的流式 usage 修正。

Anthropic 形态的统一 Messages SSE 把 ``output_tokens`` 终值放在最后一帧
``message_delta``;客户端 stop 提前掐断连接时该帧不会到达,usage sink 的
output 停留在 ``message_start`` 的初始值(≈1),账本会系统性少记已生成的
输出。OpenAI 系上游(Chat Completions / Responses)更进一步:input 也只在
终帧给出,断流时 sink 为空,历史上直接"total=0 跳过落账",输入侧 token 全部
流失。本模块提供纯函数,由 ``_stream_and_record`` 调用:

* :func:`output_chars_of_event` — 转发过程中累计已转发的可见输出字符;
* :func:`annotate_truncated_usage` — 断流终态下按字符保守估算修正 output、
  按请求上下文估算补齐缺失的 input,并在 raw_usage 上打
  ``stream_truncated`` / ``*_estimated`` 标记供下游对账识别;
* :func:`usage_reconciliation` — 把上述标记投影成 ``pricing.reconciliation``
  块,随流末 ``pricing`` 事件下发,让 DAB 把这笔记为"待对账"而不是"0 元成功"。

契约(与 DAB / UB 对齐):估算值只补**缺失**的轴,不覆盖上游已给出的权威值;
只要 sink 最终非空就一定打 ``stream_truncated=1``;被估算的轴额外打
``input_tokens_estimated=1`` / ``output_tokens_estimated=1``。
"""

from __future__ import annotations

import json
import math
from typing import Any, Mapping

# 保守 chars-per-token 经验值:覆盖 CJK / 代码 / 英文混合文本,取偏小值让
# 估算偏多,避免系统性少记;与 DAB ``billing.constants.CHARS_PER_TOKEN_ESTIMATE``
# 对齐,便于双账本对照。
TRUNCATED_CHARS_PER_TOKEN = 3.0

# 写入 raw_usage 的断流标记键(值恒为 1):T+1 对账据此识别"usage 含估算
# 修正"的行。pricing calculator 只读五个 usage 轴,这些键不参与计价。
USAGE_KEY_STREAM_TRUNCATED = "stream_truncated"
USAGE_KEY_INPUT_ESTIMATED = "input_tokens_estimated"
USAGE_KEY_OUTPUT_ESTIMATED = "output_tokens_estimated"
# 首个可见内容之前就断开、且 input 只能靠请求侧估算的行(方案 A):成本侧
# 照常计价,用户侧金额记 0;DAB 换 key 重试时这一轮 input 不会被重复收费。
USAGE_KEY_PRE_FIRST_CONTENT_DISCONNECT = "pre_first_content_disconnect"

# ``pricing`` SSE 事件 / 响应体上的对账块键名。
PRICING_RESPONSE_KEY_RECONCILIATION = "reconciliation"
RECONCILIATION_KEY_STREAM_TRUNCATED = "stream_truncated"
RECONCILIATION_KEY_ESTIMATED_FIELDS = "estimated_fields"
RECONCILIATION_KEY_PRE_FIRST_CONTENT_DISCONNECT = "pre_first_content_disconnect"

_EVENT_TYPE_CONTENT_DELTA = "content_block_delta"
# 快速预筛子串:绝大多数帧(message_start / block start・stop / ping)无需
# json 解码即可跳过,把逐帧开销压到子串查找。
_CONTENT_DELTA_MARKER = f'"{_EVENT_TYPE_CONTENT_DELTA}"'
# delta 内承载可见输出的字段(正文 / thinking / tool 入参增量)。
_DELTA_TEXT_FIELDS = ("text", "thinking", "partial_json")

_USAGE_KEY_INPUT = "input_tokens"
_USAGE_KEY_OUTPUT = "output_tokens"
_USAGE_KEY_TOTAL = "total_tokens"


def output_chars_of_event(payload_json: str) -> int:
    """统计一帧统一 Messages SSE 事件携带的可见输出字符数。

    :param payload_json: adapter 产出的 JSON 字符串(单帧事件)。
    :return: text / thinking / partial_json 增量的字符数之和;非增量帧为 0。
    """
    if _CONTENT_DELTA_MARKER not in payload_json:
        return 0
    try:
        obj = json.loads(payload_json)
    except (json.JSONDecodeError, TypeError):
        return 0
    if not isinstance(obj, dict) or obj.get("type") != _EVENT_TYPE_CONTENT_DELTA:
        return 0
    delta = obj.get("delta")
    if not isinstance(delta, dict):
        return 0
    total = 0
    for key in _DELTA_TEXT_FIELDS:
        value = delta.get(key)
        if isinstance(value, str):
            total += len(value)
    return total


def annotate_truncated_usage(
    usage: dict[str, Any],
    streamed_chars: int,
    *,
    estimated_input_tokens: int | None = None,
) -> None:
    """断流终态下原地修正 usage sink 并打标。

    * output 终值缺失时(估算 > 当前值)按已转发字符保守估算修正,打
      ``output_tokens_estimated``;
    * input 缺失(sink 无 input 或为 0)且调用方给出请求侧估算时,用估算补齐,
      打 ``input_tokens_estimated``;OpenAI 系上游断流时 sink 为空,这一步是
      输入侧事实得以落账的唯一途径;
    * ``total_tokens`` 同步为 ``input + output``(与上游终帧缺席时的口径一致);
    * 无论是否修正,只要 sink 非空都打 ``stream_truncated`` 标记。

    sink 为空且既没有输出字符也没有输入估算时维持为空,调用方据此跳过落账
    (上游尚未产出任何可追踪信号)。

    :param usage: provider adapter 维护的 usage sink(原地修改)。
    :param streamed_chars: 已转发给客户端的可见输出字符数。
    :param estimated_input_tokens: 请求侧上下文估算(pricing policy 的
        ``estimated_context_tokens``),``None`` 表示不可用。
    """
    estimated_output = (
        math.ceil(streamed_chars / TRUNCATED_CHARS_PER_TOKEN) if streamed_chars > 0 else 0
    )
    estimated_input = int(estimated_input_tokens or 0)
    if not usage and estimated_output <= 0 and estimated_input <= 0:
        return

    changed = False
    current_input = _as_int(usage.get(_USAGE_KEY_INPUT))
    if current_input <= 0 and estimated_input > 0:
        usage[_USAGE_KEY_INPUT] = estimated_input
        usage[USAGE_KEY_INPUT_ESTIMATED] = 1
        changed = True
    current_output = _as_int(usage.get(_USAGE_KEY_OUTPUT))
    if estimated_output > current_output:
        usage[_USAGE_KEY_OUTPUT] = estimated_output
        usage[USAGE_KEY_OUTPUT_ESTIMATED] = 1
        changed = True
    if changed or _USAGE_KEY_TOTAL not in usage:
        usage[_USAGE_KEY_TOTAL] = _as_int(usage.get(_USAGE_KEY_INPUT)) + _as_int(
            usage.get(_USAGE_KEY_OUTPUT)
        )
    usage[USAGE_KEY_STREAM_TRUNCATED] = 1


def mark_pre_first_content_disconnect(
    usage: dict[str, Any],
    streamed_chars: int,
    *,
    completed: bool,
) -> bool:
    """判定"首个内容前断开"并原地打标(方案 A)。

    两个条件:流未正常完成;一个可见输出字符都没转发。input 是估算值还是
    上游给出的权威值都一样命中(用户停止且零输出,用户侧记 0,
    成本侧照记)。须在 ``annotate_truncated_usage`` 之后调用。

    :param usage: 已完成断流修正的 usage sink(原地修改)。
    :param streamed_chars: 已转发给客户端的可见输出字符数。
    :param completed: 流是否正常收尾(见到 ``message_stop``)。
    :return: 是否命中并打上 ``pre_first_content_disconnect`` 标记。
    """
    if completed or streamed_chars > 0 or not usage:
        return False
    usage[USAGE_KEY_PRE_FIRST_CONTENT_DISCONNECT] = 1
    return True


def is_pre_first_content_disconnect(usage: Mapping[str, Any] | None) -> bool:
    """usage 是否带有"首个内容前断开"标记(用户侧金额应记 0)。"""
    if not usage:
        return False
    return bool(_as_int(usage.get(USAGE_KEY_PRE_FIRST_CONTENT_DISCONNECT)))


def usage_reconciliation(usage: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """把 sink 上的断流 / 估算标记投影成 ``pricing.reconciliation`` 块。

    :return: ``{"stream_truncated": bool, "estimated_fields": [...]}``;
        命中首内容前断开时额外带 ``pre_first_content_disconnect: true``
        (未命中不带该键,保持向后兼容);usage 未打任何标记时返回 ``None``
        (完整请求不带此块)。
    """
    if not usage or not _as_int(usage.get(USAGE_KEY_STREAM_TRUNCATED)):
        return None
    estimated_fields: list[str] = []
    if _as_int(usage.get(USAGE_KEY_INPUT_ESTIMATED)):
        estimated_fields.append(_USAGE_KEY_INPUT)
    if _as_int(usage.get(USAGE_KEY_OUTPUT_ESTIMATED)):
        estimated_fields.append(_USAGE_KEY_OUTPUT)
    block: dict[str, Any] = {
        RECONCILIATION_KEY_STREAM_TRUNCATED: True,
        RECONCILIATION_KEY_ESTIMATED_FIELDS: estimated_fields,
    }
    if is_pre_first_content_disconnect(usage):
        block[RECONCILIATION_KEY_PRE_FIRST_CONTENT_DISCONNECT] = True
    return block


def _as_int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


__all__ = [
    "PRICING_RESPONSE_KEY_RECONCILIATION",
    "RECONCILIATION_KEY_ESTIMATED_FIELDS",
    "RECONCILIATION_KEY_PRE_FIRST_CONTENT_DISCONNECT",
    "RECONCILIATION_KEY_STREAM_TRUNCATED",
    "TRUNCATED_CHARS_PER_TOKEN",
    "USAGE_KEY_INPUT_ESTIMATED",
    "USAGE_KEY_OUTPUT_ESTIMATED",
    "USAGE_KEY_PRE_FIRST_CONTENT_DISCONNECT",
    "USAGE_KEY_STREAM_TRUNCATED",
    "annotate_truncated_usage",
    "is_pre_first_content_disconnect",
    "mark_pre_first_content_disconnect",
    "output_chars_of_event",
    "usage_reconciliation",
]
