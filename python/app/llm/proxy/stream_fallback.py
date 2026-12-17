"""首帧前流式失败是否允许降级为非流式请求的单点裁决。

降级的目的只有一个：绕开"流式通道本身"的故障（流协议解析失败、首帧前连接中断 /
超时、流在 ``done`` 前断开）。一旦 DAB 已经给出明确的 HTTP 状态或结构化错误（HTTP
4xx/5xx 响应、带码的 SSE error 帧），说明请求已经到达后端并被明确拒绝——非流式
重发只会把同一个错误再撞一次，还让上游请求翻倍（10-29 联调实测：401 / 400 / 429 /
5xx 都收到 2 次请求）。这类错误直接上抛，交给重试 / 兜底切换 / 报错逻辑。

例外（10-30 联调）：DAB 3ccbe93 及更早版本把首帧前的上游流错误一律包成
``MODEL_HUB_UNAVAILABLE``，不带任何 HTTP 状态，真实的 429 / 401 / 400 / 超长全部丢失；
只有非流式 ``/llm/chat`` 能拿回真实错误码。这种"有码但信息已被抹掉"的帧仍降级一次。
DAB 修复后它会带上 ``upstream_http_status``，自然不再命中。
"""

from __future__ import annotations

import re
from typing import Final

from .errors import BackendProxyHttpError
from .tool_schema import InvalidToolSchemaError

#: 异常被第三方包装成只剩文本时，proxy 自己的稳定前缀 ``Backend LLM HTTP <状态码>:``
#: 仍说明拿到过明确的 HTTP 状态或结构化错误帧（见 ``BackendProxyHttpError.__init__``；
#: 无状态的 SSE error 帧记为 ``HTTP 0``）。
_HTTP_STATUS_TEXT: Final = re.compile(r"(?i)\bbackend llm http \d+:")
#: DAB 在丢失上游错误信息时使用的兜底码（presenter ``DEFAULT_ERROR_CODE``）。
LOSSY_GATEWAY_ERROR_CODE: Final = "MODEL_HUB_UNAVAILABLE"


def _is_lossy_gateway_error(error: BackendProxyHttpError) -> bool:
    info = getattr(error, "info", None)
    if info is None:
        return False
    return (
        (info.code or "").upper() == LOSSY_GATEWAY_ERROR_CODE and not info.status and info.upstream_http_status is None
    )


def allows_non_stream_fallback(exc: BaseException) -> bool:
    """True = 首帧前的这次失败属于流式通道问题，可以降级为一次非流式请求。

    调用方保证尚未产出任何 chunk；已出帧的失败一律不降级，不在这里判断。
    """
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, BackendProxyHttpError):
            return _is_lossy_gateway_error(current)
        if isinstance(current, InvalidToolSchemaError):
            return False
        if _HTTP_STATUS_TEXT.search(str(current)):
            return False
        current = current.__cause__ or current.__context__
    return True
