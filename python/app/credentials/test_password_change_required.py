"""Q-91 首次登录强制改密在 Sidecar 侧的识别：三种信封、对外 code，以及不被误判成额度 / 权限 / 登录问题。

三种信封：UB 直连 ``{code, data.error}``、DAB 完整 ``{detail: {code, error, dab_code}}``、
生产 DAB 只带 ``{detail: {code}}``。判定要求 HTTP 403，不看 ``dab_code``。
"""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import httpx
import pytest

from app.credentials.lease import CredentialLeaseError
from app.credentials.password_change_required import (
    CODE_PASSWORD_CHANGE_REQUIRED,
    PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE,
    is_password_change_required_http_response,
    is_password_change_required_response,
    password_change_required_in,
)
from app.credentials.provider import CredentialProvider
from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient
from app.knowledge.drive_client import gateway_failure, is_password_change_gateway_error
from app.knowledge.drive_download import drive_download
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.llm.proxy.auth_revoked import http_error_from_response

UB_BODY = {
    "code": 4223,
    "message": "password change required",
    "data": {"error": "PASSWORD_CHANGE_REQUIRED", "details": {"allowed_ops": ["change_password"]}},
}
DAB_FULL_BODY = {
    "detail": {
        "code": 4223,
        "error": "PASSWORD_CHANGE_REQUIRED",
        "dab_code": "ENTITLEMENT_UNAVAILABLE",
        "upstream_service": "userbackend",
        "upstream_http_status": 403,
    }
}
DAB_CODE_ONLY_BODY = {"detail": {"code": 4223, "message": "password change required", "retryable": False}}
ENVELOPES = [UB_BODY, DAB_FULL_BODY, DAB_CODE_ONLY_BODY]


@pytest.mark.parametrize("body", ENVELOPES)
def test_all_three_envelopes_are_recognized_on_403(body):
    assert password_change_required_in(body) is True
    assert is_password_change_required_response(403, body) is True
    assert is_password_change_required_http_response(httpx.Response(403, json=body)) is True


@pytest.mark.parametrize("body", ENVELOPES)
def test_other_statuses_never_count(body):
    assert is_password_change_required_response(401, body) is False
    assert is_password_change_required_response(503, body) is False
    assert is_password_change_required_http_response(httpx.Response(401, json=body)) is False


@pytest.mark.parametrize(
    "body",
    [
        {"detail": {"dab_code": "ENTITLEMENT_UNAVAILABLE", "code": "ENTITLEMENT_UNAVAILABLE"}},
        {"detail": {"error": "password_change_required"}},
        {"code": True, "data": {"error": "FORBIDDEN"}},
        {"code": 4031, "data": None},
        {"detail": "Forbidden"},
        None,
        "PASSWORD_CHANGE_REQUIRED",
    ],
)
def test_lookalikes_are_not_password_change(body):
    assert is_password_change_required_response(403, body) is False


def test_non_json_403_is_not_password_change():
    assert is_password_change_required_http_response(httpx.Response(403, content=b"<html>forbidden</html>")) is False


@pytest.mark.parametrize("body", ENVELOPES)
def test_llm_stream_error_reports_the_host_code_and_is_not_retryable(body):
    error = http_error_from_response(httpx.Response(403, json=body))
    assert error.info.code == CODE_PASSWORD_CHANGE_REQUIRED
    assert error.info.retryable is False
    assert error.status == 403


def test_llm_plain_entitlement_403_keeps_its_own_code():
    body = {"detail": {"code": "ENTITLEMENT_UNAVAILABLE", "dab_code": "ENTITLEMENT_UNAVAILABLE"}}
    error = http_error_from_response(httpx.Response(403, json=body))
    assert error.info.code != CODE_PASSWORD_CHANGE_REQUIRED


@pytest.mark.parametrize("body", ENVELOPES)
def test_direct_dab_tools_raise_the_change_password_message(body):
    request = httpx.Request("POST", "https://dab.example/images")
    response = httpx.Response(403, json=body, request=request)
    with pytest.raises(httpx.HTTPStatusError) as raised:
        CredentialProvider().raise_for_dab_status(response, "ctx-1")
    assert str(raised.value) == PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE


def test_knowledge_error_is_not_retryable_and_not_auth_required():
    error = KnowledgeError(KnowledgeErrorCode.PASSWORD_CHANGE_REQUIRED)
    assert error.retryable is False
    assert "KNOWLEDGE_PASSWORD_CHANGE_REQUIRED" in error.public_message()
    assert PASSWORD_CHANGE_REQUIRED_TOOL_MESSAGE in error.public_message()


@pytest.mark.asyncio
@pytest.mark.parametrize("body", ENVELOPES)
async def test_storage_403_4223_is_not_forbidden_and_not_retried(body):
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(403, json=body)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        with installed_lease(agent_backend_url="https://dab.test", backend_url="https://ub.test"):
            with pytest.raises(KnowledgeError) as raised:
                await StorageClient(http).list_folders()
    assert raised.value.code == KnowledgeErrorCode.PASSWORD_CHANGE_REQUIRED
    assert len(calls) == 1


def test_host_lease_refusal_is_passed_through_unchanged():
    payload = {"code": CODE_PASSWORD_CHANGE_REQUIRED, "message": "m", "retryable": False}
    error = CredentialLeaseError.from_payload(403, payload)
    assert error.code == CODE_PASSWORD_CHANGE_REQUIRED
    assert error.retryable is False
    assert error.requires_reauth is False


def _download_rejection(status: int, **error: str) -> httpx.Response:
    """宿主 `/secure/cloud-drive/download` 的失败体：`{type, message}` 之外带结构化 `code`。"""
    request = httpx.Request("POST", "http://127.0.0.1/secure/cloud-drive/download")
    body = {"success": False, "error": {"type": "SandboxExecution", "message": "m", **error}}
    return httpx.Response(status, json=body, request=request)


def test_gateway_upload_and_download_rejections_map_to_knowledge_code():
    upload = httpx.Response(502, json={"success": False, "error": {"code": CODE_PASSWORD_CHANGE_REQUIRED}})
    assert gateway_failure(upload) == (KnowledgeErrorCode.PASSWORD_CHANGE_REQUIRED, "")
    assert is_password_change_gateway_error(_download_rejection(500, code=CODE_PASSWORD_CHANGE_REQUIRED)) is True
    assert is_password_change_gateway_error(_download_rejection(500, code="CLOUD_DRIVE_DOWNLOAD_FAILED")) is False


def test_gateway_message_prefix_alone_is_not_password_change():
    tagged = _download_rejection(500, message=f"[{CODE_PASSWORD_CHANGE_REQUIRED}] password change required")
    assert is_password_change_gateway_error(tagged) is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("code", "expected"),
    [
        (CODE_PASSWORD_CHANGE_REQUIRED, KnowledgeErrorCode.PASSWORD_CHANGE_REQUIRED),
        ("CLOUD_DRIVE_DOWNLOAD_FAILED", KnowledgeErrorCode.DRIVE_DOWNLOAD_FAILED),
    ],
)
async def test_drive_download_judges_password_change_by_gateway_code(code, expected):
    response = _download_rejection(500, code=code)
    proxy = MagicMock()
    proxy.cloud_drive_download.side_effect = httpx.HTTPStatusError("gw", request=response.request, response=response)
    with patch("app.knowledge.drive_download._proxy", return_value=proxy):
        with pytest.raises(KnowledgeError) as raised:
            await drive_download(MagicMock(), "thread-1", {"object_uuid": "b" * 32})
    assert raised.value.code == expected
