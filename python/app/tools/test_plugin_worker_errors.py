import json
import logging

import httpx
import pytest

from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools.plugin_worker_constants import (
    CATEGORY_DENIED,
    CATEGORY_PLUGIN_ERROR,
    CATEGORY_TRANSPORT,
    HOST_ONLY_METHOD_HINT,
    PLUGIN_WORKER_HOST_ONLY_METHOD,
    PLUGIN_WORKER_INVOKE_FAILED,
    PLUGIN_WORKER_REMOTE_ERROR,
    REDACTED_COOKIE,
    REDACTED_JWT,
    REDACTED_SECRET,
    WORKER_ERROR_MESSAGE_PREFIX,
    WORKER_ERROR_SUMMARY_MAX_CHARS,
    WORKER_ERROR_TRUNCATED_SUFFIX,
)
from app.tools.plugin_worker_errors import summarize_worker_text
from app.tools.plugin_worker_tool import _plugin_worker

BEARER = "abcDEF123ghiJKL456mnoPQR"
JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk"
HIGH_ENTROPY = "Zx9Qw3Er7Ty1Ui5Op0As4Df8Gh2Jk6Lm"


def _status_error(status: int, body: dict) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://127.0.0.1/secure/plugin/worker/invoke")
    response = httpx.Response(status, json=body, request=request)
    return httpx.HTTPStatusError(f"{status} for url: {json.dumps(body)}", request=request, response=response)


async def _invoke_with_error(monkeypatch: pytest.MonkeyPatch, error: Exception) -> str:
    async def fake_invoke(self, payload):  # noqa: ARG001
        raise error

    monkeypatch.setattr("app.tools.plugin_worker_tool.RustSecurityProxy.plugin_worker_invoke", fake_invoke)
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id="stream-1",
        plugin_bindings=[
            {
                "instance_id": "instance-1",
                "plugin_id": "example.ocr-ui",
                "plugin_version": "1.0.0",
                "workspace_id": "main",
                "snapshot_version": 2,
                "skill_name": "plugin.example.ocr-ui",
            }
        ],
    )
    try:
        return await _plugin_worker(worker_id="default", service_id=None, method="ocr.extract")
    finally:
        reset_agent_request_context(tokens)


def _parse(output: str) -> dict:
    assert output.startswith(WORKER_ERROR_MESSAGE_PREFIX)
    return json.loads(output[len(WORKER_ERROR_MESSAGE_PREFIX) :])


@pytest.mark.asyncio
async def test_bearer_token_from_plugin_error_never_reaches_model_or_log(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    remote = f"{PLUGIN_WORKER_REMOTE_ERROR}:-32000:upstream rejected:Authorization: Bearer {BEARER}"
    with caplog.at_level(logging.WARNING, logger="app.tools.plugin_worker_tool"):
        output = await _invoke_with_error(monkeypatch, _status_error(422, {"error": remote}))
    assert BEARER not in output
    assert BEARER not in caplog.text
    parsed = _parse(output)
    assert parsed["code"] == PLUGIN_WORKER_REMOTE_ERROR
    assert parsed["category"] == CATEGORY_PLUGIN_ERROR
    assert parsed["rpc_code"] == -32000
    assert parsed["status"] == 422
    assert "upstream rejected" in parsed["summary"]


def test_jwt_cookie_password_and_high_entropy_are_replaced() -> None:
    cookie_line = f"session {JWT} expired; Cookie: sid=s3cr3tSid; theme=dark"
    raw = f"{cookie_line}\nlogin password=hunter2 failed, blob {HIGH_ENTROPY}"
    out = summarize_worker_text(raw)
    for secret in (JWT, "s3cr3tSid", "hunter2", HIGH_ENTROPY):
        assert secret not in out
    assert REDACTED_JWT in out
    assert REDACTED_COOKIE in out
    assert "password=[REDACTED]" in out
    assert REDACTED_SECRET in out


def test_paths_emails_and_phones_are_replaced() -> None:
    out = summarize_worker_text(r"cannot open C:\Users\alice\secret.txt for alice@example.com 13812345678")
    assert "alice" not in out
    assert "13812345678" not in out


def test_plain_error_text_is_kept_readable() -> None:
    assert summarize_worker_text("file not found") == "file not found"


def test_long_error_is_truncated_to_limit() -> None:
    out = summarize_worker_text("not found " * 500)
    assert len(out) == WORKER_ERROR_SUMMARY_MAX_CHARS + len(WORKER_ERROR_TRUNCATED_SUFFIX)
    assert out.endswith(WORKER_ERROR_TRUNCATED_SUFFIX)


@pytest.mark.asyncio
async def test_host_error_code_is_preserved(monkeypatch: pytest.MonkeyPatch) -> None:
    output = await _invoke_with_error(monkeypatch, _status_error(403, {"error": "PLUGIN_WORKER_POLICY_DENIED"}))
    parsed = _parse(output)
    assert parsed["code"] == "PLUGIN_WORKER_POLICY_DENIED"
    assert parsed["category"] == CATEGORY_DENIED
    assert parsed["summary"] == ""


@pytest.mark.asyncio
async def test_explicit_gateway_code_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    body = {"error": "task constrained session", "code": "ISSUE_INDIRECT_EXEC_DENIED"}
    parsed = _parse(await _invoke_with_error(monkeypatch, _status_error(403, body)))
    assert parsed["code"] == "ISSUE_INDIRECT_EXEC_DENIED"
    assert parsed["summary"] == "task constrained session"


@pytest.mark.asyncio
async def test_host_only_method_code_gets_a_hint(monkeypatch: pytest.MonkeyPatch) -> None:
    output = await _invoke_with_error(monkeypatch, _status_error(403, {"error": PLUGIN_WORKER_HOST_ONLY_METHOD}))
    first_line, _, hint = output.partition("\n")
    assert _parse(first_line)["code"] == PLUGIN_WORKER_HOST_ONLY_METHOD
    assert hint == HOST_ONLY_METHOD_HINT


@pytest.mark.asyncio
async def test_other_codes_get_no_host_only_hint(monkeypatch: pytest.MonkeyPatch) -> None:
    output = await _invoke_with_error(monkeypatch, _status_error(403, {"error": "PLUGIN_WORKER_POLICY_DENIED"}))
    assert HOST_ONLY_METHOD_HINT not in output


@pytest.mark.asyncio
async def test_tool_never_sends_an_origin(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict = {}

    async def fake_invoke(self, payload):  # noqa: ARG001
        captured.update(payload)
        return {"result_json": "{}"}

    monkeypatch.setattr("app.tools.plugin_worker_tool.RustSecurityProxy.plugin_worker_invoke", fake_invoke)
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id="stream-1",
        plugin_bindings=[
            {
                "instance_id": "instance-1",
                "plugin_id": "example.ocr-ui",
                "plugin_version": "1.0.0",
                "workspace_id": "main",
                "snapshot_version": 2,
                "skill_name": "plugin.example.ocr-ui",
            }
        ],
    )
    try:
        await _plugin_worker(worker_id="default", service_id=None, method="ocr.extract")
    finally:
        reset_agent_request_context(tokens)
    assert "origin" not in captured["caller"]


@pytest.mark.asyncio
async def test_transport_error_gets_stable_code(monkeypatch: pytest.MonkeyPatch) -> None:
    parsed = _parse(await _invoke_with_error(monkeypatch, httpx.ConnectError("connection refused")))
    assert parsed["code"] == PLUGIN_WORKER_INVOKE_FAILED
    assert parsed["category"] == CATEGORY_TRANSPORT
    assert "connection refused" in parsed["summary"]
