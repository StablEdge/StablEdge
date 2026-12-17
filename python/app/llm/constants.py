"""LLM 引擎层（`app.llm.engine`）的具名常量。"""

from __future__ import annotations

#: 能力画像拉取失败时，上次成功的画像最多还能沿用多久。画像（是否多模态、上下文窗口）
#: 极少变动；而一次 DAB 抖动就把多模态模型当成纯文本，会让这一轮丢掉 view_image、
#: 丢掉用户附图。超过此时长仍拉不到才退回空画像，避免无限期沿用已下线的配置。
PROFILE_STALE_MAX_AGE_SECONDS = 24 * 60 * 60

#: 画像拉取失败原因类别，只用于日志；不记录异常原文，异常里可能带完整 URL。
PROFILE_FAILURE_HTTP_STATUS = "http_status"
PROFILE_FAILURE_TIMEOUT = "timeout"
PROFILE_FAILURE_CONNECT = "connect_error"
PROFILE_FAILURE_NO_CREDENTIALS = "no_credentials"
PROFILE_FAILURE_INVALID_RESPONSE = "invalid_response"
PROFILE_FAILURE_OTHER = "other_error"

#: 后台辅助调用（准入研判、转发摘要）取模型的来源，只用于日志，按优先级排列。
BACKGROUND_MODEL_SOURCE_AGENT_SLOT = "agent_slot"
BACKGROUND_MODEL_SOURCE_FALLBACK_CHAIN = "fallback_chain"
BACKGROUND_MODEL_SOURCE_CATALOG = "catalog"

__all__ = [
    "PROFILE_STALE_MAX_AGE_SECONDS",
    "PROFILE_FAILURE_HTTP_STATUS",
    "PROFILE_FAILURE_TIMEOUT",
    "PROFILE_FAILURE_CONNECT",
    "PROFILE_FAILURE_NO_CREDENTIALS",
    "PROFILE_FAILURE_INVALID_RESPONSE",
    "PROFILE_FAILURE_OTHER",
    "BACKGROUND_MODEL_SOURCE_AGENT_SLOT",
    "BACKGROUND_MODEL_SOURCE_FALLBACK_CHAIN",
    "BACKGROUND_MODEL_SOURCE_CATALOG",
]
