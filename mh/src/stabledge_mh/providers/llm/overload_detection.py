"""上游"过载 / 繁忙"错误识别（provider 无关）。

中继常见的过载响应：一种是 502 body 为 ``"Our servers are currently
overloaded. Please try again later."``，另一种是 SSE 错误事件
``type=upstream_error`` + ``"The service is busy. Please retry later."``。二者都是
上游容量问题而不是网关故障，若统一落在 ``PROVIDER_CALL_FAILED``（HTTP 502），
运营侧无法与"供应商真的挂了"区分，客户端也无法据此选择退避重试。

本模块只做识别，不做异常构造；各 error_mapping 命中后统一映射到
``ErrorCodeEnum.PROVIDER_OVERLOADED``（retryable，HTTP 503）。
"""

from __future__ import annotations

import re

# 明确表示过载的 ``error.type`` 字面量（OpenAI / Anthropic / 常见中继）。
OVERLOADED_ERROR_TYPES: frozenset[str] = frozenset(
    {
        "overloaded_error",
        "server_overloaded_error",
        "engine_overloaded_error",
        "model_overloaded",
        "service_unavailable",
        "service_unavailable_error",
    }
)

# ``error.message`` 中的过载 / 繁忙措辞（大小写不敏感）。刻意保守：只匹配
# 明确的 overloaded / busy / capacity 表达，避免把普通 5xx 误判为过载。
_OVERLOADED_MESSAGE_PATTERN = re.compile(
    r"(currently overloaded|servers? (is|are) overloaded|overloaded\b|"
    r"service is busy|server is busy|system is busy|too busy|"
    r"at capacity|out of capacity|insufficient capacity)",
    re.IGNORECASE,
)


def is_overloaded_error(error_type: str | None, message: str | None) -> bool:
    """``error.type`` 或 ``error.message`` 是否表明上游过载 / 繁忙。"""
    if error_type and error_type.strip().lower() in OVERLOADED_ERROR_TYPES:
        return True
    if message and _OVERLOADED_MESSAGE_PATTERN.search(message):
        return True
    return False
