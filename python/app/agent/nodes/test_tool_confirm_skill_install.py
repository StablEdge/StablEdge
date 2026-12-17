from __future__ import annotations

from unittest.mock import patch

import httpx
import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.skills.constants import SKILL_INSTALL_APPROVAL_METADATA_KEY
from app.skills.install_approval import CODE_PREVIEW_MISSING
from app.tools import skill_install

_ARGS = {"action_name": "安装", "action": "commit", "preview_token": "p1", "candidate_id": "c1", "candidate_hash": "h1"}


class _Service:
    def __init__(self, error: Exception | None = None) -> None:
        self.payloads: list[dict] = []
        self.error = error

    async def register_approval(self, payload):
        self.payloads.append(payload)
        if self.error:
            raise self.error
        return {"registered": True}


def _preview(risk_code: str = "") -> dict:
    return {
        "source": {"type": "local_directory", "path": "C:/demo"},
        "source_type": "local_directory",
        "source_trust": "local",
        "source_hash": "abcdef1234567890",
        "risks": [],
        "candidates": [
            {
                "candidate_id": "c1",
                "candidate_hash": "h1",
                "metadata": {"name": "demo"},
                "files": [],
                "risks": [{"code": risk_code, "level": "high", "message": "m"}] if risk_code else [],
            }
        ],
    }


async def _confirm(service: _Service, metadata: dict, outcome=ApprovalOutcome.APPROVED, args=_ARGS):
    captured: dict = {}

    async def answer(**kwargs):
        captured.update(kwargs)
        return outcome

    with (
        patch.object(permission_manager, "request_approval_outcome", answer),
        patch.object(skill_install, "_service", lambda: service),
    ):
        result = await confirm_before_run(
            "skill_install", args, "call-1", metadata, {"configurable": {"thread_id": "thread-1"}}
        )
    return result, captured


@pytest.fixture(autouse=True)
def _clean_cache():
    yield
    skill_install._PREVIEW_APPROVAL_CACHE.clear()


@pytest.mark.asyncio
async def test_registers_ticket_before_card_and_injects_claim_after_approval() -> None:
    skill_install._PREVIEW_APPROVAL_CACHE["p1"] = _preview()
    service = _Service()

    result, captured = await _confirm(service, {"thread_id": "thread-1"})

    assert service.payloads == [
        {
            "approval_id": "thread-1:skill_install:call-1",
            "thread_id": "thread-1",
            "preview_token": "p1",
            "candidate_id": "c1",
            "candidate_hash": "h1",
        }
    ]
    assert captured["approval_id"] == "thread-1:skill_install:call-1"
    assert result.blocked_message == ""
    assert result.attestation_metadata()[SKILL_INSTALL_APPROVAL_METADATA_KEY] == {
        "approval_id": "thread-1:skill_install:call-1",
        "thread_id": "thread-1",
    }


@pytest.mark.asyncio
async def test_subagent_registers_with_parent_thread_and_batch_ids() -> None:
    service = _Service()
    args = {"action_name": "安装", "action": "commit", "preview_token": "p1", "candidate_ids": ["c2", "c1"]}

    await _confirm(service, {"thread_id": "subagent-x", "parent_thread_id": "parent-1"}, args=args)

    assert service.payloads[0]["approval_id"] == "subagent-x:skill_install:call-1"
    assert service.payloads[0]["thread_id"] == "parent-1"
    assert service.payloads[0]["candidate_ids"] == ["c2", "c1"]
    assert "candidate_id" not in service.payloads[0]


@pytest.mark.asyncio
async def test_registration_rejection_blocks_without_card() -> None:
    request = httpx.Request("POST", "http://127.0.0.1/secure/skills/install/approval")
    response = httpx.Response(403, json={"code": CODE_PREVIEW_MISSING, "message": "x"}, request=request)
    service = _Service(httpx.HTTPStatusError("403", request=request, response=response))

    result, captured = await _confirm(service, {"thread_id": "thread-1"})

    assert result.blocked_message.startswith(f"Error: {CODE_PREVIEW_MISSING}: ")
    assert captured == {}


@pytest.mark.asyncio
async def test_denied_card_injects_nothing() -> None:
    result, _ = await _confirm(_Service(), {"thread_id": "thread-1"}, outcome=ApprovalOutcome.REJECTED)

    assert result.blocked_message
    assert result.attestation_metadata() == {}


@pytest.mark.asyncio
async def test_safety_off_skips_card_and_registration() -> None:
    service = _Service()
    result, captured = await _confirm(service, {"thread_id": "thread-1", "agent_safety_confirmation_enabled": False})

    assert service.payloads == [] and captured == {}
    assert result.attestation_metadata() == {}


@pytest.mark.asyncio
async def test_forced_risk_confirms_single_call_even_when_safety_off() -> None:
    skill_install._PREVIEW_APPROVAL_CACHE["p1"] = _preview("needs_admin")
    service = _Service()

    result, captured = await _confirm(service, {"thread_id": "thread-1", "agent_safety_confirmation_enabled": False})

    assert len(service.payloads) == 1
    assert captured["allow_session_wide"] is False
    assert captured["turn_wide_allowed"] is False
    assert captured["event_extra"]["approval_scope"] == APPROVAL_SCOPE_SINGLE_CALL
    assert SKILL_INSTALL_APPROVAL_METADATA_KEY in result.attestation_metadata()


@pytest.mark.asyncio
async def test_unattended_does_not_register() -> None:
    service = _Service()
    metadata = {"thread_id": "thread-1", "unattended": True, "unattended_profile": "full"}

    result, _ = await _confirm(service, metadata)

    assert service.payloads == []
    assert result.blocked_message == ""
