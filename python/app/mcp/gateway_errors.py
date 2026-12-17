"""网关请求失败的分类与日志摘要（``gateway.McpGateway`` 用；纯 Python）。

- 宿主不可用（连不上、超时、路由不存在 404/405/501、5xx）→ :class:`GatewayUnavailable`，调用回
  ``LOCAL_MCP_DISABLED``：``/secure/mcp/call`` 按设计永远回三态，出现 5xx 说明那条路由挂了或宿主整体不可用；
- 其余 4xx 且没有结构化错误体 → 宿主拒绝了请求（多半是请求体与宿主 ``CallRequest`` 不符），
  回 ``LOCAL_MCP_PROTOCOL_ERROR``；
- 只有返回体真的解析不了才说「无法解析的结果」。

日志只记状态码与宿主返回体摘要（脱敏、截断），不记请求参数。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from app.mcp.constants import ERROR_CODE_KEY, LEGACY_ERROR_CODE_KEY, MCP_HOST_BODY_LOG_MAX_CHARS
from app.mcp.errors import GATEWAY_UNAVAILABLE_CODE, LOCAL_MCP_PROTOCOL_ERROR

logger = logging.getLogger(__name__)

#: 4xx 里只有这几个视为「宿主没有这个能力」，其余 4xx 带结构化错误体时按业务错误处理。
UNAVAILABLE_STATUS = frozenset({404, 405, 501})
CLIENT_ERROR_MIN = 400
SERVER_ERROR_MIN = 500
_TRUNCATED_MARK = "…"

UNAVAILABLE_MESSAGE = "本地 MCP 不可用。"
TIMEOUT_MESSAGE = "等待宿主响应超时。"
SERVER_ERROR_MESSAGE = "宿主内部错误（HTTP {status}），本地 MCP 暂不可用。"
REJECTED_MESSAGE = "宿主拒绝了请求（HTTP {status}，通常是请求格式不符）。"
UNPARSEABLE_MESSAGE = "宿主返回了无法解析的结果。"
UNEXPECTED_MESSAGE = "调用本地 MCP 宿主时出错（{kind}）。"


class GatewayUnavailable(Exception):
    """宿主没有 MCP 能力或暂时不可达。"""


def error_code_of(data: Mapping[str, Any]) -> str:
    """错误码以契约的 ``error_code`` 为准；兼容早期宿主分支的 ``code``。"""
    return str(data.get(ERROR_CODE_KEY) or data.get(LEGACY_ERROR_CODE_KEY) or "")


def structured_error_body(error: Exception) -> dict[str, Any] | None:
    response = getattr(error, "response", None)
    if response is None:
        return None
    try:
        body = response.json()
    except Exception:
        return None
    return body if isinstance(body, dict) and error_code_of(body) else None


def status_of(error: BaseException | None) -> int | None:
    import httpx

    return error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None


def is_unavailable(error: Exception) -> bool:
    import httpx

    if isinstance(error, httpx.TransportError):
        return True
    status = status_of(error)
    return status is not None and (status in UNAVAILABLE_STATUS or status >= SERVER_ERROR_MIN)


def body_summary(error: BaseException | None) -> str:
    """宿主返回体摘要：先脱敏再截断到 ``MCP_HOST_BODY_LOG_MAX_CHARS``；没有返回体时为空串。"""
    from app.logging_redaction import redact_paths, redact_sensitive

    response = getattr(error, "response", None)
    try:
        text = str(response.text).strip() if response is not None else ""
    except Exception:
        return ""
    text = redact_paths(redact_sensitive(text))
    if len(text) > MCP_HOST_BODY_LOG_MAX_CHARS:
        return text[:MCP_HOST_BODY_LOG_MAX_CHARS] + _TRUNCATED_MARK
    return text


def unavailable_failure(error: GatewayUnavailable) -> tuple[str, str]:
    """宿主不可用时回给模型的 (码, 说明)；原因在 ``__cause__`` 上。"""
    import httpx

    cause = error.__cause__
    if isinstance(cause, httpx.TimeoutException):
        return GATEWAY_UNAVAILABLE_CODE, TIMEOUT_MESSAGE
    status = status_of(cause)
    if status is not None and status >= SERVER_ERROR_MIN and status not in UNAVAILABLE_STATUS:
        logger.warning("MCP call: host error status=%s body=%s", status, body_summary(cause))
        return GATEWAY_UNAVAILABLE_CODE, SERVER_ERROR_MESSAGE.format(status=status)
    return GATEWAY_UNAVAILABLE_CODE, UNAVAILABLE_MESSAGE


def call_failure(error: Exception) -> tuple[str, str]:
    """宿主可达但调用失败时回给模型的 (码, 说明)，并记一条带状态码与返回体摘要的告警。"""
    status = status_of(error)
    if status is not None and CLIENT_ERROR_MIN <= status < SERVER_ERROR_MIN:
        logger.warning("MCP call rejected by host: status=%s body=%s", status, body_summary(error))
        return LOCAL_MCP_PROTOCOL_ERROR, REJECTED_MESSAGE.format(status=status)
    if isinstance(error, ValueError):
        # resp.json() 失败抛 json.JSONDecodeError（ValueError 子类）：这才是真正的「解析不了」。
        logger.warning("MCP call: unparseable host response: %s", type(error).__name__)
        return LOCAL_MCP_PROTOCOL_ERROR, UNPARSEABLE_MESSAGE
    logger.warning("MCP call failed: %s status=%s body=%s", type(error).__name__, status, body_summary(error))
    return LOCAL_MCP_PROTOCOL_ERROR, UNEXPECTED_MESSAGE.format(kind=type(error).__name__)
