"""LLM 调用守护的 DAB 稳定码表（从 ``llm_retry`` 拆出的常量，单一真源）。

- ``AUTO_RETRYABLE_DAB_CODES``：结构化信封路径的自动重试白名单；
- ``DAB_CODE_RETRY_CAPS``：个别码的自动重试次数上限（低于主回答退避预算）；
- ``RETRACT_ATTEMPT_DAB_CODES``：失败那次尝试已流式外发的段要整段撤回的码。
"""

from __future__ import annotations

from typing import Final

# 事件名真源在 ``app.agent.eventbus.names``；旧位置转导出，0.4.7 删。
from app.agent.eventbus.names import CUSTOM_EVENT_LLM_ATTEMPT_RETRACT as CUSTOM_EVENT_LLM_ATTEMPT_RETRACT

#: DAB：上游返回了 name 为空的 tool_use。DAB 不下发它的增量、不发 done、不录制不计费；
#: 这一轮这次尝试的输出整体作废（流式错误帧与非流式 502 同口径）。
CODE_UPSTREAM_TOOL_CALL_INVALID: Final = "UPSTREAM_TOOL_CALL_INVALID"

# 结构化信封（`BackendProxyHttpError`）路径的自动重试白名单：只有 DAB 标 `retryable=True`
# **且** code 在此集合内才原样重发。集合按"网关稳定码"维护（对照修复清单 2026-09-10
# 第 2 项的网关错误码全表）；不在此集合的新码即便 retryable=True 也 fail-closed。
#
# 明确**不**在集合内（原样重发无意义）：`PROVIDER_RESPONSE_INCOMPLETE`（网关
# NonRetryableProviderException 默认码）、`INVALID_TOOL_HISTORY`、
# `CONTEXT_TIER_LIMIT_EXCEEDED`、`MODEL_NOT_*`、`PROVIDER_AUTH_FAILED`、所有
# `IDEMPOTENCY_*` / `COMPANY_SCOPE_*` / `VALIDATION_*` / `UNSUPPORTED_*`。
AUTO_RETRYABLE_DAB_CODES: Final = frozenset(
    {
        # DAB 自身
        "4822",
        "MODEL_HUB_TIMEOUT",
        "MODEL_HUB_UNAVAILABLE",
        "UPSTREAM_DISCONNECT",
        CODE_UPSTREAM_TOOL_CALL_INVALID,
        # 网关：传输 / 过载 / 限流 / key
        "PROVIDER_CONNECT_TIMEOUT",
        "PROVIDER_READ_TIMEOUT",
        "PROVIDER_CONNECTION_FAILED",
        "PROVIDER_UPSTREAM_DISCONNECTED",
        "PROVIDER_OVERLOADED",
        "PROVIDER_CALL_FAILED",
        "PROVIDER_RATE_LIMITED",
        "PROVIDER_KEY_UNAVAILABLE",
        # 网关：MCP
        "MCP_TIMEOUT",
        "MCP_DISCOVERY_FAILED",
        "MCP_TOOL_CALL_FAILED",
        # 旧 DAB / 旧网关兜底 marker（帧内无 code 时 DAB 会把 error.type 当 code）
        "timeout_error",
        "upstream_disconnect",
        "overloaded_error",
    }
)

#: 码 → 一次调用内最多自动重试几次（与调用方退避预算取小）。模型偶发吐出无名工具调用，
#: 原样重发一次大概率恢复；连续两次就交给用户手动重试，不再白等后两档退避。
DAB_CODE_RETRY_CAPS: Final[dict[str, int]] = {CODE_UPSTREAM_TOOL_CALL_INVALID: 1}

#: 失败即作废这次尝试的码：失败那次已流式外发的正文 / 思考 / 工具调用段由前端整段撤回、不落库。
RETRACT_ATTEMPT_DAB_CODES: Final = frozenset({CODE_UPSTREAM_TOOL_CALL_INVALID})

