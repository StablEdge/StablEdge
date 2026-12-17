"""后台压缩任务的状态、丢弃原因与消息锚点常量。"""

from __future__ import annotations

from enum import StrEnum

# 事件名真源在 ``app.agent.eventbus.names``（值取自 Rust ``agent_sse_events`` codegen）；旧位置转导出，0.4.7 删。
from app.agent.eventbus.names import CUSTOM_EVENT_COMPACT_APPLIED as CUSTOM_EVENT_COMPACT_APPLIED
from app.agent.eventbus.names import CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED as CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED
from app.agent.eventbus.names import CUSTOM_EVENT_COMPACT_DISCARDED as CUSTOM_EVENT_COMPACT_DISCARDED


class CompactJobStatus(StrEnum):
    RUNNING = "running"
    READY = "ready"
    DISCARDED = "discarded"


class CompactDiscardReason(StrEnum):
    """``compact_discarded`` 的 reason；前端目前只记日志，取值登记在 docs/events.md。"""

    PREFIX_CHANGED = "prefix_changed"
    CUT_MISSING = "cut_missing"
    MODEL_CHANGED = "model_changed"
    WINDOW_CHANGED = "window_changed"
    CANCELLED = "cancelled"
    FAILED = "failed"
    # 瞬时错误（限流、超时、断连）：放弃本次，不计入失败熔断。
    TRANSIENT = "transient"
    # 切点翻不成前端锚点（cut_anchor）：前端无从登记暂存，换入只会让两端历史分叉。
    ANCHOR_UNMAPPED = "anchor_unmapped"
    # 本轮流已结束（done / error / 取消）：P0 只在本轮内送达，轮末主动作废。
    TURN_ENDED = "turn_ended"


#: 不计入按会话失败次数的丢弃原因：真实历史还在，只是这次摘要白做。
NON_FAILURE_DISCARD_REASONS: frozenset[CompactDiscardReason] = frozenset(
    {
        CompactDiscardReason.PREFIX_CHANGED,
        CompactDiscardReason.CUT_MISSING,
        CompactDiscardReason.MODEL_CHANGED,
        CompactDiscardReason.WINDOW_CHANGED,
        CompactDiscardReason.CANCELLED,
        CompactDiscardReason.TRANSIENT,
        CompactDiscardReason.ANCHOR_UNMAPPED,
        CompactDiscardReason.TURN_ENDED,
    }
)

# 切点锚点：LangChain 给模型产出的 AIMessage 的 id 是 ``lc_run--<run_id>``；前端下发的历史消息
# 由 message_builder 写成 ``seg:<seqNo>``。合成的 AIMessage 只有 add_messages 补的 uuid，不能当切点。
MODEL_RUN_MESSAGE_ID_PREFIX = "lc_run--"
# 非流式生成时 LangChain 在 run_id 后追加 ``-<generation 序号>``（``lc_run--<run_id>-0``）。
RUN_GENERATION_SEPARATOR = "-"
SEGMENT_MESSAGE_ID_PREFIX = "seg:"
ANCHORED_MESSAGE_ID_PREFIXES: tuple[str, ...] = (MODEL_RUN_MESSAGE_ID_PREFIX, SEGMENT_MESSAGE_ID_PREFIX)
# AIMessage.additional_kwargs 键：值为真表示这条消息在前端没有对应 segment，不能当切点。
# 标在被 plugin_guard 驳回（TOKEN_RETRACT 撤回或缓冲后清掉）的迭代与合成提示上；序列化不外发该键。
UNANCHORED_MESSAGE_KEY = "stabledge_unanchored"
# 前端把 Harness 收尾总结 segment 回流成以此开头的 ai 历史项（src/stores/historyAssistantTurn.ts），
# 它不是主模型的迭代，message_builder 据此打上 UNANCHORED_MESSAGE_KEY。
HARNESS_SUMMARY_HISTORY_PREFIX = "【任务收尾总结】"

# AgentState 键：无人值守轮（任务中心节点）与宿主后台唤醒轮（渠道回路）没有前端认领后台结果，走同步压缩。
UNATTENDED_STATE_KEY = "unattended"
HOST_BACKGROUND_WAKE_STATE_KEY = "host_background_wake"

# 压缩任务 id 前缀，关联前后端事件与认领。
COMPACTION_ID_PREFIX = "compaction-"

COMPACT_PAYLOAD_COMPACTION_ID = "compaction_id"
# 切点消息 id；stream_routes 翻成前端可用的 ``cut_anchor`` 后不外发原值。
COMPACT_PAYLOAD_CUT_MESSAGE_ID = "cut_message_id"
COMPACT_PAYLOAD_CUT_ANCHOR = "cut_anchor"
# 换入后原样保留的尾部消息条数；摘要卡显示「保留最近 N 条消息」。
COMPACT_PAYLOAD_MESSAGES_RETAINED = "messages_retained"
CUT_ANCHOR_SEQ = "seq"
CUT_ANCHOR_MODEL_ITERATION_ID = "model_iteration_id"
