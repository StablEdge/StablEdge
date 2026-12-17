"""压缩相关常量：消息标记、图自定义事件名与 payload 键（stream_routes / 前端消费）。"""

from __future__ import annotations

# 事件名真源在 ``app.agent.eventbus.names``；旧位置转导出，0.4.7 删。
from app.agent.eventbus.names import CUSTOM_EVENT_COMPACT_DONE as CUSTOM_EVENT_COMPACT_DONE
from app.agent.eventbus.names import CUSTOM_EVENT_COMPACT_FAILED as CUSTOM_EVENT_COMPACT_FAILED
from app.agent.eventbus.names import CUSTOM_EVENT_COMPACT_STARTED as CUSTOM_EVENT_COMPACT_STARTED

# 前端 `historyAssembly.SUMMARY_HANDOFF_PREFIX` 必须与此逐字一致：压缩后下一轮重建的摘要消息
# 要与压缩当轮发出的相同，上下文周期的锚点也按这条消息的全文计算。
SUMMARY_HANDOFF_PREFIX = (
    "This conversation was compacted from an earlier, longer exchange. "
    "Below is the handoff state capturing everything needed to continue. "
    "Large tool outputs were intentionally omitted — re-run the referenced "
    "tools/paths if full detail is required. "
    "Continue the work naturally based on this context.\n\n"
)
HARNESS_CHECKPOINT_MARKER = "[HARNESS_CHECKPOINT]"
# 技能附件与 checkpoint 合成一条消息时的分隔；前端只存合成后的全文，不再拆分。
ATTACHMENTS_SEPARATOR = "\n\n"

# Payload keys consumed by stream_routes/frontend.
COMPACT_PAYLOAD_TOKENS_BEFORE = "tokens_before"
COMPACT_PAYLOAD_TOKENS_AFTER = "tokens_after"
COMPACT_PAYLOAD_MESSAGES_COMPACTED = "messages_compacted"
COMPACT_PAYLOAD_MESSAGES_BEFORE = "messages_before"
COMPACT_PAYLOAD_SUMMARY_TEXT = "summary_text"
COMPACT_PAYLOAD_ATTACHMENTS_TEXT = "attachments_text"
COMPACT_PAYLOAD_SKILL_RUNTIME_STATE = "skill_runtime_state"
COMPACT_PAYLOAD_CONTEXT_WINDOW = "context_window"
COMPACT_PAYLOAD_REASON = "reason"
COMPACT_PAYLOAD_CACHE_EPOCH = "cache_epoch"
# 压缩后补发的 head 消息全文与它的 definitionState：前端随摘要存下，下一轮重建在同一位置。
COMPACT_PAYLOAD_REISSUE_HEAD = "reissue_head"
COMPACT_PAYLOAD_REISSUE_STATE = "reissue_definition_state"
# 压缩时路径激活的技能：激活它们的工具调用已压进摘要，下一轮按这份名单并回。
COMPACT_PAYLOAD_ACTIVE_SKILLS = "active_skills"
