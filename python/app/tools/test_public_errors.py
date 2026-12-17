import logging
from unittest.mock import AsyncMock

import pytest

from app.security_proxy.base import gateway_failure_log_level
from app.tools.memory_actions import memory_read
from app.tools.memory_error_constants import MEMORY_PROJECT_UNAVAILABLE, MEMORY_PROJECT_UNAVAILABLE_MESSAGE
from app.tools.public_errors import PUBLIC_ERROR_FALLBACK_MESSAGE, public_tool_error

_GLOBAL_PROJECT_BODY = (
    '{"success":false,"error":{"type":"Validation","message":"Validation error: '
    f'{MEMORY_PROJECT_UNAVAILABLE}: global thread has no project memory"}}}}'
)


def test_global_thread_project_memory_is_non_retryable_with_scope_hint() -> None:
    result = public_tool_error("memory", RuntimeError(_GLOBAL_PROJECT_BODY))
    assert result.startswith(f"Error: {MEMORY_PROJECT_UNAVAILABLE}: ")
    assert MEMORY_PROJECT_UNAVAILABLE_MESSAGE in result
    assert 'scope="user"' in result and 'scope="thread"' in result
    assert "retryable=false" in result
    assert PUBLIC_ERROR_FALLBACK_MESSAGE not in result


def test_gateway_log_level_downgrades_only_expected_rejections() -> None:
    assert gateway_failure_log_level(400, _GLOBAL_PROJECT_BODY) == logging.WARNING
    # 宿主把存储故障也包成 400 Validation：可重试代码仍记 ERROR。
    assert gateway_failure_log_level(400, '{"error":"MEMORY_STORAGE_UNAVAILABLE"}') == logging.ERROR
    assert gateway_failure_log_level(400, '{"error":"something unknown"}') == logging.ERROR
    assert gateway_failure_log_level(500, _GLOBAL_PROJECT_BODY) == logging.ERROR


@pytest.mark.asyncio
async def test_memory_read_global_thread_logs_warning_not_error(caplog: pytest.LogCaptureFixture) -> None:
    proxy = AsyncMock()
    proxy.memory_read.side_effect = RuntimeError(public_tool_error("memory", RuntimeError(_GLOBAL_PROJECT_BODY)))
    with caplog.at_level(logging.WARNING):
        result = await memory_read(proxy, "project", "thread-global")
    assert "retryable=false" in result
    assert MEMORY_PROJECT_UNAVAILABLE_MESSAGE in result
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert any(r.levelno == logging.WARNING for r in caplog.records)


@pytest.mark.asyncio
async def test_memory_read_storage_failure_still_logs_error(caplog: pytest.LogCaptureFixture) -> None:
    proxy = AsyncMock()
    proxy.memory_read.side_effect = RuntimeError('{"error":"MEMORY_STORAGE_UNAVAILABLE"}')
    with caplog.at_level(logging.WARNING):
        result = await memory_read(proxy, "project", "thread-1")
    assert "retryable=true" in result
    assert any(r.levelno == logging.ERROR for r in caplog.records)


def test_rule_proposal_error_does_not_expose_schema_details() -> None:
    result = public_tool_error(
        "rule_proposal",
        RuntimeError(
            "Validation error: RULE_PROPOSAL_STORAGE_UNAVAILABLE: "
            "table rule_proposal_receipt has no column named chain_revision"
        ),
    )
    assert "RULE_PROPOSAL_STORAGE_UNAVAILABLE" in result
    assert "retryable=true" in result
    assert "rule_proposal_receipt" not in result
    assert "chain_revision" not in result


def test_unknown_memory_error_does_not_expose_internal_exception() -> None:
    result = public_tool_error(
        "memory",
        RuntimeError("JoinError worker panic at C:\\private\\user.db"),
    )
    assert "MEMORY_INTERNAL_ERROR" in result
    assert "JoinError" not in result
    assert "user.db" not in result


def test_memory_kind_errors_get_readable_non_retryable_hints() -> None:
    for code, hint in (
        ("MEMORY_DEEP_TOO_LONG", "改存为经验记忆"),
        ("MEMORY_EXPERIENCE_TOO_LONG", "拆成多条"),
        ("MEMORY_TITLE_REQUIRED", "需要标题"),
        ("MEMORY_TITLE_TOO_LONG", "缩短"),
        ("MEMORY_KIND_INVALID", "deep"),
    ):
        result = public_tool_error("memory", RuntimeError(f'{{"error":"{code}: detail text"}}'))
        assert result.startswith(f"Error: {code}: ")
        assert hint in result
        assert "retryable=false" in result
        assert "detail text" not in result


def test_budget_error_keeps_usage_detail() -> None:
    body = (
        '{"error":"MEMORY_DEEP_BUDGET_EXCEEDED: scope uses 20/20 entries and 1400/1500 characters; '
        'this entry needs 30 more characters"}'
    )
    result = public_tool_error("memory", RuntimeError(body))
    assert "深刻记忆额度已满" in result
    assert "20/20 entries and 1400/1500 characters" in result
    assert '"' not in result


def test_public_error_is_not_wrapped_twice() -> None:
    first = public_tool_error(
        "memory",
        RuntimeError(
            '{"error":"MEMORY_SHORT_ID_AMBIGUOUS: abcdef12 matches several memories; use a full id: mem-a, mem-b"}'
        ),
    )
    assert "mem-a, mem-b" in first
    assert public_tool_error("memory", RuntimeError(first)) == first
