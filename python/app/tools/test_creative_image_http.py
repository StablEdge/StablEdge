"""creative_image 传输层回归：503 可重试退避（轮询内）、他处改密 401（内测问题 0077）。"""

from __future__ import annotations

from collections.abc import Callable

import httpx
import pytest

from app.credentials import credential_provider
from app.credentials.password_changed import PASSWORD_CHANGED_TOOL_MESSAGE
from app.credentials.testing import installed_lease
from app.tools import creative_image as tool_module
from app.tools import creative_image_http as module
from app.tools.creative_image_constants import (
    COMPANY_BALANCE_INSUFFICIENT_MESSAGE,
    HTTP_FORBIDDEN,
    HTTP_PAYMENT_REQUIRED,
    IMAGE_TIMEOUT_ERROR,
    PERSONAL_BALANCE_INSUFFICIENT,
    PERSONAL_BALANCE_INSUFFICIENT_MESSAGE,
    POLL_DELAY_STEP_SECONDS,
    POLL_INITIAL_DELAY_SECONDS,
    POLL_MAX_DELAY_SECONDS,
    REAL_NAME_REQUIRED,
    REAL_NAME_REQUIRED_MESSAGE,
)
from app.tools.creative_image_modes import CreativeImageError

DAB_URL = "https://dab.example"
CTX = "ctx-creative"
PASSWORD_CHANGED_BODY = {"detail": {"code": 401, "message": "token revoked", "error": "PASSWORD_CHANGED"}}
PLAIN_401_BODY = {"detail": {"code": 401, "message": "token revoked"}}
# DAB api/llm_admission.py 的个人余额预检拒绝体。
BALANCE_INSUFFICIENT_BODY = {
    "detail": {
        "code": "PERSONAL_BALANCE_INSUFFICIENT",
        "message": "top up the personal wallet before using this feature",
        "retryable": False,
        "currency": "CNY",
        "available": "0.00",
    }
}
REAL_NAME_REQUIRED_BODY = {
    "detail": {
        "code": "REAL_NAME_REQUIRED",
        "message": "complete real-name verification first",
        "retryable": False,
    }
}
SUCCEEDED = {"task_id": "task-1", "status": "succeeded"}


def _route(monkeypatch: pytest.MonkeyPatch, status: int, body: object) -> list[httpx.Request]:
    """让传输层的 httpx.AsyncClient 走 MockTransport，固定返回 ``status`` / ``body``。"""
    seen: list[httpx.Request] = []
    real_client = httpx.AsyncClient

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, json=body)

    def factory(**kwargs: object) -> httpx.AsyncClient:
        return real_client(transport=httpx.MockTransport(handler), **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(module.httpx, "AsyncClient", factory)
    return seen


def _scripted(outcomes: list[object], calls: list[tuple[str, str]]) -> Callable[..., object]:
    """按顺序交出结果（异常则抛出）；用完后重复最后一个。cancel 请求一律成功。"""
    queue = list(outcomes)

    async def fake_request(method: str, path: str, **_kwargs: object) -> dict[str, object]:
        calls.append((method, path))
        if path.endswith("/cancel"):
            return {}
        outcome = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(outcome, Exception):
            raise outcome
        return outcome  # type: ignore[return-value]

    return fake_request


@pytest.fixture
def sleeps(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    recorded: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded.append(delay)

    monkeypatch.setattr(module.asyncio, "sleep", fake_sleep)
    return recorded


@pytest.mark.asyncio
async def test_poll_backs_off_on_retryable_503_then_succeeds(
    monkeypatch: pytest.MonkeyPatch, sleeps: list[float]
) -> None:
    calls: list[tuple[str, str]] = []
    retryable = module.CreativeImageRetryableError("service restarting")
    monkeypatch.setattr(module, "_dab_request", _scripted([retryable, retryable, SUCCEEDED], calls))

    task = await module._poll_task("task-1")

    assert task == SUCCEEDED
    assert len(calls) == 3
    assert sleeps == [POLL_INITIAL_DELAY_SECONDS, POLL_INITIAL_DELAY_SECONDS + POLL_DELAY_STEP_SECONDS]


@pytest.mark.asyncio
async def test_poll_delay_is_capped(monkeypatch: pytest.MonkeyPatch, sleeps: list[float]) -> None:
    retryable = module.CreativeImageRetryableError("busy")
    steps = int((POLL_MAX_DELAY_SECONDS - POLL_INITIAL_DELAY_SECONDS) / POLL_DELAY_STEP_SECONDS) + 3
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(module, "_dab_request", _scripted([retryable] * steps + [SUCCEEDED], calls))

    await module._poll_task("task-1")

    assert max(sleeps) == POLL_MAX_DELAY_SECONDS
    assert sleeps[-1] == POLL_MAX_DELAY_SECONDS


@pytest.mark.asyncio
async def test_poll_retryable_503_still_bounded_by_timeout(
    monkeypatch: pytest.MonkeyPatch, sleeps: list[float]
) -> None:
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(module, "POLL_TIMEOUT_SECONDS", 0)
    monkeypatch.setattr(module, "_dab_request", _scripted([module.CreativeImageRetryableError("down")], calls))

    with pytest.raises(CreativeImageError) as excinfo:
        await module._poll_task("task-1")

    assert str(excinfo.value) == IMAGE_TIMEOUT_ERROR

    assert calls[-1] == ("POST", "/tasks/task-1/cancel")
    assert sleeps == []


@pytest.mark.asyncio
async def test_poll_does_not_retry_non_retryable_errors(monkeypatch: pytest.MonkeyPatch, sleeps: list[float]) -> None:
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(module, "_dab_request", _scripted([CreativeImageError("bad request")], calls))

    with pytest.raises(CreativeImageError, match="bad request") as excinfo:
        await module._poll_task("task-1")

    assert not isinstance(excinfo.value, module.CreativeImageRetryableError)
    assert len(calls) == 1
    assert sleeps == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "body",
    [
        {"detail": {"code": "SERVICE_UNAVAILABLE", "message": "restarting", "retryable": True}},
        {"code": "SERVICE_UNAVAILABLE", "message": "restarting", "retryable": True},
    ],
)
async def test_dab_request_marks_retryable_503(monkeypatch: pytest.MonkeyPatch, body: dict) -> None:
    _route(monkeypatch, 503, body)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(module.CreativeImageRetryableError, match="restarting"):
            await module._dab_request("GET", "/tasks/task-1")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "body"),
    [
        (503, {"detail": {"message": "maintenance"}}),
        (503, {"detail": {"message": "maintenance", "retryable": "true"}}),
        (500, {"detail": {"message": "maintenance", "retryable": True}}),
    ],
)
async def test_dab_request_other_failures_are_not_retryable(
    monkeypatch: pytest.MonkeyPatch, status: int, body: dict
) -> None:
    _route(monkeypatch, status, body)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError, match="maintenance") as excinfo:
            await module._dab_request("GET", "/tasks/task-1")
    assert not isinstance(excinfo.value, module.CreativeImageRetryableError)


@pytest.mark.asyncio
async def test_dab_request_password_changed_marks_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = _route(monkeypatch, 401, PASSWORD_CHANGED_BODY)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError) as excinfo:
            await module._dab_request("GET", "/capabilities")
        marked = credential_provider()._password_changed_context

    assert str(excinfo.value) == PASSWORD_CHANGED_TOOL_MESSAGE
    assert marked == CTX
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_dab_request_plain_401_keeps_old_behaviour(monkeypatch: pytest.MonkeyPatch) -> None:
    _route(monkeypatch, 401, PLAIN_401_BODY)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError, match="token revoked"):
            await module._dab_request("GET", "/capabilities")
        marked = credential_provider()._password_changed_context

    assert marked is None


@pytest.mark.asyncio
async def test_capability_tool_reports_password_changed(monkeypatch: pytest.MonkeyPatch) -> None:
    _route(monkeypatch, 401, PASSWORD_CHANGED_BODY)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        result = await tool_module.list_image_model_capabilities.coroutine()

    assert result.startswith("Error:")
    assert PASSWORD_CHANGED_TOOL_MESSAGE in result


@pytest.mark.asyncio
async def test_dab_request_maps_personal_balance_insufficient(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = _route(monkeypatch, HTTP_PAYMENT_REQUIRED, BALANCE_INSUFFICIENT_BODY)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError) as excinfo:
            await module._dab_request("POST", "/generations", json={})

    assert not isinstance(excinfo.value, module.CreativeImageRetryableError)
    assert str(excinfo.value) == PERSONAL_BALANCE_INSUFFICIENT_MESSAGE
    # 桌面生图卡片靠业务码原文显示「去充值」。
    assert PERSONAL_BALANCE_INSUFFICIENT in str(excinfo.value)
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_dab_request_maps_company_balance_insufficient(monkeypatch: pytest.MonkeyPatch) -> None:
    # P-037：公司钱包用完，返回体沿用 denial 结构（根上平铺），不能说成个人余额不足。
    body = {"code": "COMPANY_BALANCE_INSUFFICIENT", "message": "m", "quota": {}, "extension_options": []}
    seen = _route(monkeypatch, HTTP_PAYMENT_REQUIRED, body)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError) as excinfo:
            await module._dab_request("POST", "/generations", json={})

    assert not isinstance(excinfo.value, module.CreativeImageRetryableError)
    assert str(excinfo.value) == COMPANY_BALANCE_INSUFFICIENT_MESSAGE
    assert PERSONAL_BALANCE_INSUFFICIENT not in str(excinfo.value)
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_dab_request_other_402_keeps_server_message(monkeypatch: pytest.MonkeyPatch) -> None:
    _route(monkeypatch, HTTP_PAYMENT_REQUIRED, {"detail": {"code": "OTHER", "message": "pay first"}})
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError, match="pay first") as excinfo:
            await module._dab_request("POST", "/generations", json={})

    assert PERSONAL_BALANCE_INSUFFICIENT not in str(excinfo.value)


@pytest.mark.asyncio
async def test_dab_request_maps_real_name_required(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = _route(monkeypatch, HTTP_FORBIDDEN, REAL_NAME_REQUIRED_BODY)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError) as excinfo:
            await module._dab_request("POST", "/generations", json={})

    assert not isinstance(excinfo.value, module.CreativeImageRetryableError)
    assert str(excinfo.value) == REAL_NAME_REQUIRED_MESSAGE
    # 桌面生图卡片靠业务码原文显示「去实名」。
    assert REAL_NAME_REQUIRED in str(excinfo.value)
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_dab_request_real_name_code_on_other_status_keeps_server_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _route(monkeypatch, HTTP_PAYMENT_REQUIRED, REAL_NAME_REQUIRED_BODY)
    with installed_lease(agent_backend_url=DAB_URL, auth_context_id=CTX):
        with pytest.raises(CreativeImageError, match="complete real-name verification first"):
            await module._dab_request("POST", "/generations", json={})
