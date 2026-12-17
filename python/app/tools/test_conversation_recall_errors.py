"""046 故障：search / get / status 失败时结果一律带错误码与原因，冒号后不会为空。"""

from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.tools.conversation_constants import (
    RECALL_GATEWAY_FAILED,
    RECALL_GATEWAY_TIMEOUT,
    RECALL_GATEWAY_UNAVAILABLE,
    RECALL_UNEXPECTED_ERROR,
)
from app.tools.conversation_recall_format import describe_recall_error
from app.tools.conversation_tools import conversation

_REQUEST = httpx.Request("POST", "http://gateway/secure/recall/conversation/get")
_PREFIX = "conversation_get failed"


def _response_error(status: int, **kwargs: object) -> httpx.HTTPStatusError:
    response = httpx.Response(status, request=_REQUEST, **kwargs)
    return httpx.HTTPStatusError("ignored", request=_REQUEST, response=response)


def test_read_timeout_has_code_although_httpx_text_is_empty() -> None:
    error = httpx.ReadTimeout("", request=_REQUEST)
    assert str(error) == "", "前提：httpx 读超时的异常文本是空串"
    text = describe_recall_error(_PREFIX, error)
    assert text.startswith(f"{_PREFIX}: {RECALL_GATEWAY_TIMEOUT}: Host did not answer within 15s")
    assert "ReadTimeout" in text


def test_host_json_error_passes_code_and_message() -> None:
    error = _response_error(504, json={"code": "RECALL_QUERY_TIMEOUT", "message": "stopped after 10s"})
    assert describe_recall_error(_PREFIX, error) == f"{_PREFIX}: RECALL_QUERY_TIMEOUT: stopped after 10s"


def test_host_plain_text_error_keeps_status_and_body() -> None:
    error = _response_error(502, text="bad gateway")
    assert describe_recall_error(_PREFIX, error) == f"{_PREFIX}: {RECALL_GATEWAY_FAILED}: HTTP 502: bad gateway"


def test_connect_error_is_reported_as_unavailable() -> None:
    error = httpx.ConnectError("", request=_REQUEST)
    assert describe_recall_error(_PREFIX, error) == f"{_PREFIX}: {RECALL_GATEWAY_UNAVAILABLE}: ConnectError"


def test_empty_unexpected_error_reports_type() -> None:
    assert describe_recall_error(_PREFIX, KeyError()) == f"{_PREFIX}: {RECALL_UNEXPECTED_ERROR}: KeyError"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "arguments", "prefix"),
    [
        ("conversation_get", {"action": "get", "thread_id": "thread-x"}, "conversation_get failed"),
        ("conversation_search", {"action": "search", "query": "x"}, "conversation_search failed"),
        ("conversation_status", {"action": "status", "thread_id": "thread-x"}, "conversation_status failed"),
    ],
)
async def test_every_recall_action_reports_timeout_with_code(method: str, arguments: dict, prefix: str) -> None:
    with patch("app.tools.conversation_tools._proxy") as factory:
        setattr(factory.return_value, method, AsyncMock(side_effect=httpx.ReadTimeout("", request=_REQUEST)))
        text = await conversation.ainvoke(arguments)
    assert text.startswith(f"{prefix}: {RECALL_GATEWAY_TIMEOUT}: ")
