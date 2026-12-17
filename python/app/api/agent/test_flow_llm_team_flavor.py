"""Flow LLM 入口按宿主编译形态分流：团队形态的记忆整理参数规则与分支；Me 形态不受影响。"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import pytest
from pydantic import ValidationError

from app.api.agent import flow_llm_routes as routes
from app.api.agent.flow_llm_contracts import ERR_FLOW_LLM_FAILED, FlowLlmRequest
from app.flavor import FLAVOR_ENV, FLAVOR_ME

_MESSAGES = [{"role": "user", "content": "hi"}]
REVISION = "sha256:" + "ab" * 32


@pytest.fixture
def team(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(FLAVOR_ENV, raising=False)


@pytest.fixture
def me(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(FLAVOR_ENV, FLAVOR_ME)


def _team_memory(**fields) -> FlowLlmRequest:
    return FlowLlmRequest.model_validate(
        {"model_key": "m-1", "messages": _MESSAGES, "purpose": "memory_maintenance", **fields}
    )


@pytest.mark.usefixtures("team")
def test_team_memory_needs_only_attempt_id() -> None:
    req = _team_memory(attempt_id="call-1:a.b_c")
    assert req.attempt_id == "call-1:a.b_c"


@pytest.mark.usefixtures("team")
@pytest.mark.parametrize(
    "fields",
    [
        {},
        {"attempt_id": None},
        {"attempt_id": "has space"},
        {"attempt_id": "a" * 129},
        # Me 的三个字段只要出现就拒，显式 null 也拒。
        {"attempt_id": "c1", "caller": "mem:call-1"},
        {"attempt_id": "c1", "caller": None},
        {"attempt_id": "c1", "expected_config_revision": REVISION},
        {"attempt_id": "c1", "expected_config_revision": None},
        {"attempt_id": "c1", "max_upstream_attempts": 3},
        {"attempt_id": "c1", "max_upstream_attempts": None},
    ],
)
def test_team_memory_rejects_me_fields_and_bad_attempt_id(fields: dict) -> None:
    with pytest.raises(ValidationError):
        _team_memory(**fields)


@pytest.mark.usefixtures("me")
def test_me_memory_still_needs_its_own_fields() -> None:
    with pytest.raises(ValidationError):
        _team_memory(attempt_id="c1")
    req = _team_memory(caller="mem:call-1", expected_config_revision=REVISION, max_upstream_attempts=2)
    assert req.caller == "mem:call-1"


@pytest.mark.parametrize("flavor", ["team", "me"])
def test_plain_flow_rules_are_the_same_in_both_flavors(flavor: str, request: pytest.FixtureRequest) -> None:
    request.getfixturevalue(flavor)
    FlowLlmRequest(model_key="m-1", messages=_MESSAGES, attempt_id="a1")
    with pytest.raises(ValidationError):
        FlowLlmRequest(model_key="m-1", messages=_MESSAGES, caller="mem:call-1")


@pytest.mark.usefixtures("me")
def test_request_body_cannot_switch_flavor() -> None:
    """Me 形态下，按团队写法发来的记忆整理请求在校验时就被拒，不会走团队分支。"""
    with pytest.raises(ValidationError):
        FlowLlmRequest.model_validate(
            {"model_key": "m-1", "messages": _MESSAGES, "purpose": "memory_maintenance", "attempt_id": "c1"}
        )


def test_team_memory_goes_to_the_team_branch_before_any_me_check(team: None) -> None:
    req = _team_memory(attempt_id="c1")
    branch = AsyncMock(return_value="team-result")
    with (
        patch.object(routes, "_team_memory_maintenance", new=branch),
        patch.object(routes, "dab_context", new=AsyncMock()) as dab_context,
        patch.object(routes, "chat_post", new=AsyncMock()) as chat_post,
        patch.object(routes, "_core_supports") as core_supports,
    ):
        result = asyncio.run(routes.generate_flow_llm(req))
    assert result == "team-result"
    branch.assert_awaited_once_with(req)
    dab_context.assert_not_awaited()
    chat_post.assert_not_awaited()
    core_supports.assert_not_called()


def test_team_branch_refuses_until_the_team_module_is_wired(team: None) -> None:
    with patch.object(routes, "chat_post", new=AsyncMock()) as chat_post:
        result = asyncio.run(routes.generate_flow_llm(_team_memory(attempt_id="c1")))
    assert result.success is False
    assert result.code == ERR_FLOW_LLM_FAILED and result.retryable is False
    chat_post.assert_not_awaited()
