"""字符估算的会话内校准：用相邻两次真实主请求的用量差校正 ``estimate_messages_tokens``。

``estimate_messages_tokens`` 按 3 字符 / token 估算；中文工具结果实测约 1.1 字符 / token，低估约 2.7 倍。
固定开销 = 真实用量 − 消息估算，低估量会全部变成虚高的固定开销：压缩卡片的「→ after」偏高，换入后被误判仍在
硬线之上、白做一次同步压缩。

比例 k = ΔR / ΔE：ΔR 是这次与上次主请求的 prompt 用量（不含输出与推理）之差，ΔE 是上次回复及其后新增消息的
字符估算——上次回复被原样重发，其后是工具结果等新消息。只比 prompt：推理 token 不回传，算进去会让样本随思考
长短抖动。
样本经钳制后做 EWMA，存在 state 的 ``TOKEN_ESTIMATE_STATE_KEY``（压缩清锚点时不清它），并按（会话, 模型）
写进进程内有界 LRU，下一轮由 invocation 做种子。只有主请求（``_finalize_agent_usage``）会采样：摘要请求
（role=compact）不写 ``last_api_usage``，不参与。模型不同（tokenizer 不同）不沿用比例。
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Mapping, Sequence
from typing import Any

from app.agent.context.config import (
    TOKEN_ESTIMATE_DEFAULT_RATIO,
    TOKEN_ESTIMATE_EWMA_ALPHA,
    TOKEN_ESTIMATE_MAX_RATIO,
    TOKEN_ESTIMATE_MIN_RATIO,
    TOKEN_ESTIMATE_MIN_SAMPLE_TOKENS,
    TOKEN_ESTIMATE_SEED_CAPACITY,
    TOKEN_ESTIMATE_STATE_KEY,
)
from app.agent.context.tokens import (
    USAGE_FLAG_TOTAL_AUTHORITATIVE,
    context_tokens_from_usage,
    estimate_messages_tokens,
)
from app.primitives.messages import BaseMessage

#: 校准记录的字段：比例只对记下的模型有效。
CALIBRATION_MODEL = "model"
CALIBRATION_RATIO = "ratio"
CALIBRATION_SAMPLES = "samples"
_USAGE_TOTAL_KEY = "total_tokens"
_USAGE_OUTPUT_KEYS = ("output_tokens", "reasoning_tokens")
_TEXT_BLOCK = "text"

_seeds: OrderedDict[tuple[str, str], dict[str, Any]] = OrderedDict()


def clamp_ratio(ratio: float) -> float:
    return min(TOKEN_ESTIMATE_MAX_RATIO, max(TOKEN_ESTIMATE_MIN_RATIO, float(ratio)))


def _valid_record(record: Any) -> dict[str, Any] | None:
    if not isinstance(record, Mapping):
        return None
    ratio = record.get(CALIBRATION_RATIO)
    if isinstance(ratio, bool) or not isinstance(ratio, int | float) or ratio <= 0:
        return None
    return dict(record)


def calibrated_ratio(state: Mapping[str, Any] | None, model_id: str) -> float:
    """当前模型的校准比例；没有样本或记录属于别的模型时退回默认值（即只按字符估算的旧口径）。"""
    record = _valid_record((state or {}).get(TOKEN_ESTIMATE_STATE_KEY))
    if record is None or record.get(CALIBRATION_MODEL) != model_id:
        return TOKEN_ESTIMATE_DEFAULT_RATIO
    return clamp_ratio(record[CALIBRATION_RATIO])


def resolve_ratio(state: Mapping[str, Any] | None, model_id: str, namespace: str) -> float:
    """压缩与用量估算用的比例：state 里有当前模型的记录就用它，否则取跨轮种子，都没有时为默认值。"""
    record = _valid_record((state or {}).get(TOKEN_ESTIMATE_STATE_KEY))
    if record is None or record.get(CALIBRATION_MODEL) != model_id:
        record = _valid_record(calibration_seed(namespace, model_id))
    return calibrated_ratio({TOKEN_ESTIMATE_STATE_KEY: record}, model_id) if record else TOKEN_ESTIMATE_DEFAULT_RATIO


def calibration_seed(namespace: str, model_id: str) -> dict[str, Any]:
    """invocation 建初始 state 时的种子：同一会话同一模型上一次的校准记录；没有时为空（走默认值）。"""
    record = _seeds.get((namespace, model_id))
    if record is None:
        return {}
    _seeds.move_to_end((namespace, model_id))
    return dict(record)


def seeded_state(namespace: str, model_id: str) -> dict[str, Any]:
    """invocation 初始 state 的校准键：上一轮同一模型收敛的记录（本轮开头的手动压缩 / 轮后送达没有本轮样本）。"""
    return {TOKEN_ESTIMATE_STATE_KEY: calibration_seed(namespace, model_id)}


def _remember_seed(namespace: str, model_id: str, record: dict[str, Any]) -> None:
    if not namespace:
        return
    _seeds[(namespace, model_id)] = dict(record)
    _seeds.move_to_end((namespace, model_id))
    while len(_seeds) > TOKEN_ESTIMATE_SEED_CAPACITY:
        _seeds.popitem(last=False)


def clear_seeds() -> None:
    """测试与重置用。"""
    _seeds.clear()


def blend(record: Mapping[str, Any] | None, sample_ratio: float) -> tuple[float, int]:
    """把一个样本并进 EWMA：首个样本直接采用，之后按 ``TOKEN_ESTIMATE_EWMA_ALPHA`` 平滑；结果钳制在上下限内。"""
    valid = _valid_record(record)
    samples = int(valid.get(CALIBRATION_SAMPLES) or 0) if valid else 0
    sample = clamp_ratio(sample_ratio)
    if valid is None or samples <= 0:
        return sample, 1
    previous = clamp_ratio(valid[CALIBRATION_RATIO])
    blended = TOKEN_ESTIMATE_EWMA_ALPHA * sample + (1 - TOKEN_ESTIMATE_EWMA_ALPHA) * previous
    return clamp_ratio(blended), samples + 1


def _has_non_text_block(message: BaseMessage) -> bool:
    content = message.content
    if not isinstance(content, list):
        return False
    return any(isinstance(block, dict) and block.get("type", _TEXT_BLOCK) != _TEXT_BLOCK for block in content)


def prompt_tokens(usage: Mapping[str, Any] | None) -> int:
    """一次请求的 prompt 用量：``context_tokens_from_usage`` 去掉输出与推理（缓存按同一包含口径计入）。"""
    if not usage:
        return 0
    prompt_only = {key: value for key, value in usage.items() if key != _USAGE_TOTAL_KEY}
    prompt_only.update({key: 0 for key in _USAGE_OUTPUT_KEYS})
    prompt_only.pop(USAGE_FLAG_TOTAL_AUTHORITATIVE, None)
    return context_tokens_from_usage(prompt_only)


def sample_ratio(
    previous_usage: Mapping[str, Any] | None,
    previous_index: int,
    usage: Mapping[str, Any] | None,
    messages: Sequence[BaseMessage],
) -> float | None:
    """一对相邻主请求给出的比例样本；锚点缺失、增量太小或用量不增时返回 ``None``（不更新）。

    *messages* 是这次请求发出的历史，``messages[previous_index]`` 是上次的回复。
    """
    if not previous_usage or not usage or previous_index < 0 or previous_index >= len(messages):
        return None
    added = list(messages[previous_index:])
    if any(_has_non_text_block(message) for message in added):
        # 图片等块字符估算计 0、真实用量却不小：算进来会把比例拉到上限，压缩后反而高估。
        return None
    delta_real = prompt_tokens(usage) - prompt_tokens(previous_usage)
    delta_estimate = estimate_messages_tokens(added)
    if delta_estimate < TOKEN_ESTIMATE_MIN_SAMPLE_TOKENS or delta_real <= 0:
        return None
    return delta_real / delta_estimate


def record_calibration(
    update: dict[str, Any],
    state: Mapping[str, Any],
    messages: Sequence[BaseMessage],
    *,
    model_id: str,
    compacted: bool,
    namespace: str,
) -> float:
    """主请求回复后更新校准记录（写进 *update*），返回此后生效的比例。

    本节点压缩 / 换入过、或上一锚点来自别的模型时只记模型不采样：旧锚点对应的已不是这段历史。
    """
    record = _valid_record(state.get(TOKEN_ESTIMATE_STATE_KEY))
    same_model = record is not None and record.get(CALIBRATION_MODEL) == model_id
    if not same_model:
        record = _valid_record(calibration_seed(namespace, model_id))
    sample = None
    if same_model and not compacted:
        sample = sample_ratio(
            state.get("last_api_usage"),
            int(state.get("last_usage_message_index", -1)),
            update.get("last_api_usage"),
            messages,
        )
    if sample is None:
        ratio = clamp_ratio(record[CALIBRATION_RATIO]) if record else TOKEN_ESTIMATE_DEFAULT_RATIO
        samples = int(record.get(CALIBRATION_SAMPLES) or 0) if record else 0
    else:
        ratio, samples = blend(record, sample)
    updated = {CALIBRATION_MODEL: model_id, CALIBRATION_RATIO: ratio, CALIBRATION_SAMPLES: samples}
    update[TOKEN_ESTIMATE_STATE_KEY] = updated
    if samples > 0:
        _remember_seed(namespace, model_id, updated)
    return ratio
