"""同事转发摘要路由的调参常量（非协议字符串；协议字符串在 `app.agent.share_context.constants`）。

契约 summary 上限 8KB。
"""

from __future__ import annotations

SHARE_SUMMARY_MAX_BYTES = 8 * 1024
SHARE_SUMMARY_MAX_HISTORY_ITEMS = 200
SHARE_SUMMARY_MAX_INPUT_CHARS = 120_000
SHARE_SUMMARY_TIMEOUT_SECONDS = 60.0
SHARE_SUMMARY_MAX_TOKENS = 2048
SHARE_SUMMARY_TEMPERATURE = 0.2
SHARE_SUMMARY_CACHE_PURPOSE = "share_summary"

SHARE_SUMMARY_SYSTEM_PROMPT = (
    "你负责把一段对话整理成发给同事的转发摘要。用中文分点写清：目标、已做的事、结论与数据、未决问题。"
    "只依据给出的对话，不编造；不要包含密钥、口令、token、连接串等敏感信息；总长度控制在 2000 字以内。"
)
SHARE_SUMMARY_ROLE_LABELS = {"user": "用户", "assistant": "助手"}
SHARE_SUMMARY_LINE_TEMPLATE = "{label}：{content}"
