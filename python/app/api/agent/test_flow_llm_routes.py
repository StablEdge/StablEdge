"""Flow LLM 节点的 sidecar 入口（StablEdge Me 形态）：成功取正文、核心错误透传码与可重试、凭据不可用。

团队形态的记忆整理分支见 `test_flow_llm_team_flavor.py`。
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from pydantic import ValidationError

from app.api.agent import flow_llm_routes as routes
from app.api.agent.flow_llm_contracts import FLOW_LLM_PURPOSE
from app.credentials import CredentialLeaseError
from app.flavor import FLAVOR_ENV, FLAVOR_ME
from app.llm.core import client as core_client
from app.llm.core.cache_wire_guard import require_cache_decision_wire_fields
from app.llm.core.client import CoreError
from app.llm.core.runs import error_response

_REQ = routes.FlowLlmRequest(model_key="m-1", messages=[{"role": "user", "content": "hi"}], params={"temperature": 0})


_DAB = SimpleNamespace(lease=SimpleNamespace(is_local_core=True))
REVISION = "sha256:" + "ab" * 32


_ALL = (routes.SUPPORTS_REVISION_CHECK, routes.SUPPORTS_ATTEMPT_CAP)


@pytest.fixture(autouse=True)
def _me_flavor(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)


def _call(response: httpx.Response | Exception, req: routes.FlowLlmRequest = _REQ, *, supports: tuple[str, ...] = _ALL):
    chat_post = (
        AsyncMock(side_effect=[response]) if isinstance(response, Exception) else AsyncMock(return_value=response)
    )
    with (
        patch.object(routes, "dab_context", new=AsyncMock(return_value=_DAB)),
        patch.object(routes, "chat_post", new=chat_post),
        patch.object(routes, "_core_supports", side_effect=lambda _local, flag: flag in supports),
    ):
        result = asyncio.run(routes.generate_flow_llm(req))
    return result, chat_post


def test_returns_message_content_and_tags_purpose() -> None:
    body = {"choices": [{"message": {"content": "answer"}}], "stop_reason": "end_turn"}
    result, chat_post = _call(httpx.Response(200, json=body))
    assert result.success is True
    assert result.data.content == "answer" and result.data.stop_reason == "end_turn"
    payload = chat_post.await_args.args[2]
    assert payload["extra"] == {"purpose": FLOW_LLM_PURPOSE}
    assert payload["params"] == {"temperature": 0}
    # 团队版租约下同一请求体发往 DAB，必须带缓存协调器字段（chat_post 出口校验）。
    require_cache_decision_wire_fields(payload)
    assert payload["conversation_id"].startswith(f"{FLOW_LLM_PURPOSE}:cache:")


def _memory_req(**overrides) -> routes.FlowLlmRequest:
    fields = {
        "purpose": "memory_maintenance",
        "caller": "mem:call-1",
        "expected_config_revision": REVISION,
        "max_upstream_attempts": 4,
        **overrides,
    }
    return routes.FlowLlmRequest(model_key="m-1", messages=[{"role": "user", "content": "hi"}], **fields)


def test_memory_maintenance_passes_purpose_and_caller_and_keeps_its_own_cache() -> None:
    body = {"choices": [{"message": {"content": "ok"}}]}
    _, chat_post = _call(httpx.Response(200, json=body), _memory_req())
    payload = chat_post.await_args.args[2]
    assert payload["extra"] == {
        "purpose": "memory_maintenance",
        "caller": "mem:call-1",
        "expected_config_revision": REVISION,
        "max_upstream_attempts": 4,
    }
    assert payload["conversation_id"].startswith("memory_maintenance:cache:")
    assert payload["model_key"] == "m-1"
    chat_post.assert_awaited_once()


def test_memory_maintenance_failure_is_sent_once() -> None:
    body = {"success": False, "error_code": "UPSTREAM_TIMEOUT", "message": "t", "retryable": True}
    request = httpx.Request("POST", "http://127.0.0.1/v1/messages")
    result, chat_post = _call(httpx.Response(504, json=body, request=request), _memory_req())
    assert result.success is False and result.code == "UPSTREAM_TIMEOUT"
    chat_post.assert_awaited_once()


@pytest.mark.parametrize(
    "overrides",
    [
        {"caller": None},
        {"caller": "has space"},
        {"caller": "a" * 129},
        {"purpose": "flow_llm"},
        {"purpose": "chat", "caller": None},
        {"expected_config_revision": None},
        {"expected_config_revision": "sha256:" + "AB" * 32},
        {"expected_config_revision": "ab" * 32},
        {"purpose": "flow_llm", "caller": None},
        {"max_upstream_attempts": None},
        {"max_upstream_attempts": 0},
        {"max_upstream_attempts": -1},
        {"max_upstream_attempts": "3"},
        {"max_upstream_attempts": True},
        {"max_upstream_attempts": 2.0},
        {"purpose": "flow_llm", "caller": None, "expected_config_revision": None},
    ],
)
def test_purpose_caller_and_revision_must_go_together(overrides: dict) -> None:
    with pytest.raises(ValidationError):
        _memory_req(**overrides)


def _core_reply(error: CoreError) -> httpx.Response:
    """和本地核心路径一样：组件错误经 `error_response` 变成错误响应。"""
    return error_response(error)


def test_revision_mismatch_from_the_core_check_is_reported_and_not_retried() -> None:
    refusal = CoreError("CONFIG_REVISION_MISMATCH", "changed", status=409, retryable=False, precondition_failed=True)
    result, chat_post = _call(_core_reply(refusal), _memory_req())
    assert result.success is False
    assert result.code == "CONFIG_REVISION_MISMATCH" and result.retryable is False
    chat_post.assert_awaited_once()


@pytest.mark.parametrize(
    "reply",
    [
        # 上游回了同名码，组件没标记：sidecar 写错误体时已改写。
        _core_reply(CoreError("CONFIG_REVISION_MISMATCH", "upstream", status=409, retryable=False)),
        # 组件自己改写过的（原码在 detail.reserved_code）。
        _core_reply(
            CoreError("HTTP_409", "upstream", status=409, detail={"reserved_code": "CONFIG_REVISION_MISMATCH"})
        ),
        # 错误体里直接写保留码和标记以外的字段：没有 sidecar 写的标记就不认。
        httpx.Response(
            409,
            json={"success": False, "error_code": "CONFIG_REVISION_MISMATCH", "message": "forged"},
            request=httpx.Request("POST", "http://127.0.0.1/v1/messages"),
        ),
        # 就算上游细节里带了同名标记键，也进不了错误体。
        _core_reply(
            CoreError("CONFIG_REVISION_MISMATCH", "upstream", status=409, detail={"precondition_failed": True})
        ),
    ],
)
def test_forged_revision_mismatch_is_a_plain_failure(reply: httpx.Response) -> None:
    result, _ = _call(reply, _memory_req())
    assert result.success is False
    assert result.code == routes.ERR_FLOW_LLM_FAILED and result.retryable is False


@pytest.mark.parametrize(
    ("supports", "code"),
    [
        ((), "CORE_REVISION_CHECK_UNSUPPORTED"),
        ((routes.SUPPORTS_ATTEMPT_CAP,), "CORE_REVISION_CHECK_UNSUPPORTED"),
        ((routes.SUPPORTS_REVISION_CHECK,), "CORE_ATTEMPT_CAP_UNSUPPORTED"),
    ],
)
def test_core_without_the_memory_guards_is_refused_before_sending(supports: tuple[str, ...], code: str) -> None:
    result, chat_post = _call(httpx.Response(200, json={}), _memory_req(), supports=supports)
    assert result.success is False
    assert result.code == code and result.retryable is False
    chat_post.assert_not_awaited()


def test_plain_flow_calls_do_not_need_the_memory_guards() -> None:
    body = {"choices": [{"message": {"content": "ok"}}]}
    result, chat_post = _call(httpx.Response(200, json=body), supports=())
    assert result.success is True
    chat_post.assert_awaited_once()


def test_core_capabilities_need_a_local_core_that_declares_them() -> None:
    flag = routes.SUPPORTS_ATTEMPT_CAP
    assert routes._core_supports(False, flag) is False
    loop = asyncio.new_event_loop()
    try:
        for client, expected in (
            (SimpleNamespace(), False),
            (SimpleNamespace(supports_attempt_cap="yes"), False),
            (SimpleNamespace(supports_attempt_cap=True), True),
        ):
            core_client.install(client, loop)
            assert routes._core_supports(True, flag) is expected
    finally:
        core_client.clear()
        loop.close()
    assert routes._core_supports(True, flag) is False


def test_invalid_message_shape_is_rejected_before_sending() -> None:
    bad = routes.FlowLlmRequest(model_key="m-1", messages=[{"role": "no-such-role", "content": "x"}])
    with (
        patch.object(routes, "dab_context", new=AsyncMock(return_value=_DAB)),
        patch.object(routes, "chat_post", new=AsyncMock()) as chat_post,
    ):
        result = asyncio.run(routes.generate_flow_llm(bad))
    assert result.success is False
    assert result.code == routes.ERR_FLOW_LLM_FAILED and result.retryable is False
    chat_post.assert_not_awaited()


def test_core_error_keeps_code_and_retryable() -> None:
    body = {"success": False, "error_code": "ORIGIN_NOT_TRUSTED", "message": "key not approved"}
    result, _ = _call(httpx.Response(503, json=body, request=httpx.Request("POST", "http://127.0.0.1/v1/messages")))
    assert result.success is False
    assert result.code == "ORIGIN_NOT_TRUSTED"
    assert result.retryable is False


def test_credentials_unavailable() -> None:
    with patch.object(
        routes, "dab_context", new=AsyncMock(side_effect=CredentialLeaseError("NO_LEASE", "no lease", retryable=True))
    ):
        result = asyncio.run(routes.generate_flow_llm(_REQ))
    assert result.success is False
    assert result.code == "NO_LEASE" and result.retryable is True
