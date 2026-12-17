"""他处改密（内测问题 0077）在 Sidecar 凭据层的回归：识别、错误形状、按上下文拒收租约。"""

from __future__ import annotations

import contextlib
import re

import httpx
import pytest

from app.credentials.lease import CODE_SESSION_INVALID, CredentialLeaseError, now_seconds
from app.credentials.password_changed import (
    ERROR_PASSWORD_CHANGED,
    PASSWORD_CHANGED_TOOL_MESSAGE,
    is_password_changed_http_response,
    is_password_changed_response,
    password_changed_error,
    password_changed_in,
)
from app.credentials.provider import CredentialProvider

#: DAB 透传 UB 401 的形状（FastAPI ``detail``）与 UB 直连包络形状。
DAB_BODY = {"detail": {"code": 401, "message": "token revoked", "error": "PASSWORD_CHANGED"}}
UB_BODY = {"code": 401, "message": "token revoked", "data": {"error": "PASSWORD_CHANGED"}}
#: 前端 ``PASSWORD_CHANGED_TAG_PATTERN`` 与 ``DEAD_REFRESH_CODE_PATTERN`` 的等价写法。
FRONTEND_TAG = re.compile(r"\berror=PASSWORD_CHANGED\b")


def lease_payload(ctx: str, generation: int = 1) -> dict:
    issued = now_seconds()
    return {
        "leaseId": f"lease-{ctx}-{generation}",
        "generation": generation,
        "authContextId": ctx,
        "userUuid": "user-1",
        "companyUuid": "company-1",
        "token": f"token-{ctx}-{generation}",
        "backendUrl": "https://api.example",
        "agentBackendUrl": "https://dab.example",
        "deviceUuid": "device-1",
        "issuedAt": issued,
        "expiresAt": issued + 3600,
    }


@pytest.fixture
def host(monkeypatch):
    """宿主租约接口的假实现：按顺序返回给定的租约。"""

    def install(payloads: list[dict]) -> list[dict]:
        queue = list(payloads)
        served: list[dict] = []

        def handler(_request: httpx.Request) -> httpx.Response:
            payload = queue.pop(0)
            served.append(payload)
            return httpx.Response(200, json=payload)

        @contextlib.asynccontextmanager
        async def client_factory():
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                yield client

        monkeypatch.setattr("app.credentials.provider.loopback_client", client_factory)
        monkeypatch.setattr("app.credentials.provider.config.rust_security_url", "http://127.0.0.1:9999")
        monkeypatch.setattr("app.credentials.provider.config.plugin_broker_token", "broker-token")
        return served

    return install


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        (DAB_BODY, True),
        (UB_BODY, True),
        ({"detail": {"error": "password_changed"}}, False),
        ({"detail": {"error": "PASSWORD_CHANGED_X"}}, False),
        ({"detail": "Not authenticated"}, False),
        ({"error": "PASSWORD_CHANGED"}, False),
        (None, False),
        ("PASSWORD_CHANGED", False),
    ],
)
def test_password_changed_in_only_matches_exact_reason(body, expected):
    assert password_changed_in(body) is expected


def test_only_401_counts():
    assert is_password_changed_response(401, DAB_BODY) is True
    assert is_password_changed_response(403, DAB_BODY) is False
    assert is_password_changed_response(401, {"detail": {"code": 401, "message": "token revoked"}}) is False


def test_error_has_the_host_session_invalid_shape():
    error = password_changed_error()
    assert error.code == CODE_SESSION_INVALID
    assert error.retryable is False
    assert error.requires_reauth is True
    assert error.status == 401
    assert str(error).startswith("credential session is no longer valid: code=401 status=401: ")
    assert FRONTEND_TAG.search(str(error))
    assert ERROR_PASSWORD_CHANGED in str(error)


@pytest.mark.asyncio
async def test_marked_context_is_refused_until_a_new_context_arrives(host):
    served = host([lease_payload("ctx-1"), lease_payload("ctx-1", 2), lease_payload("ctx-2")])
    provider = CredentialProvider()
    first = await provider.acquire()
    assert first.auth_context_id == "ctx-1"

    provider.mark_password_changed("ctx-1")
    assert provider.peek() is None
    with pytest.raises(CredentialLeaseError) as refused:
        await provider.acquire()
    assert FRONTEND_TAG.search(str(refused.value))
    assert provider.peek() is None

    # 重新登录后宿主给出新上下文：解除标记，照常缓存。
    renewed = await provider.acquire()
    assert renewed.auth_context_id == "ctx-2"
    assert provider.peek() is renewed
    assert len(served) == 3


@pytest.mark.parametrize(
    ("response", "expected"),
    [
        (httpx.Response(401, json=DAB_BODY), True),
        (httpx.Response(401, json={"detail": {"code": 401, "message": "token revoked"}}), False),
        (httpx.Response(401, text="<html>unauthorized</html>"), False),
        (httpx.Response(403, json=DAB_BODY), False),
        (httpx.Response(200, json={"ok": True}), False),
    ],
)
def test_mark_if_password_changed_for_tool_responses(response, expected):
    provider = CredentialProvider()
    assert is_password_changed_http_response(response) is expected
    assert provider.mark_if_password_changed(response, "ctx-9") is expected
    assert (provider._password_changed_context == "ctx-9") is expected


def _with_request(status: int, **kwargs) -> httpx.Response:
    return httpx.Response(status, request=httpx.Request("POST", "https://dab.example/llm/chat"), **kwargs)


def test_raise_for_dab_status_password_changed_marks_and_raises_hint():
    provider = CredentialProvider()
    with pytest.raises(httpx.HTTPStatusError) as raised:
        provider.raise_for_dab_status(_with_request(401, json=DAB_BODY), "ctx-7")
    assert str(raised.value) == PASSWORD_CHANGED_TOOL_MESSAGE
    assert provider._password_changed_context == "ctx-7"


def test_raise_for_dab_status_other_responses_behave_like_raise_for_status():
    provider = CredentialProvider()
    provider.raise_for_dab_status(_with_request(200, json={"ok": True}), "ctx-8")
    with pytest.raises(httpx.HTTPStatusError) as raised:
        provider.raise_for_dab_status(_with_request(401, json={"detail": {"message": "token revoked"}}), "ctx-8")
    assert PASSWORD_CHANGED_TOOL_MESSAGE not in str(raised.value)
    assert provider._password_changed_context is None
