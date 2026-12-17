from __future__ import annotations

import json

import httpx
import pytest

from app.runtime.context import current_stream_id, current_thread_id, current_turn_id
from app.skills.constants import SKILL_INSTALL_APPROVAL_METADATA_KEY
from app.skills.install_approval import CODE_MISSING, REASON_PROFILE_INSUFFICIENT
from app.skills.install_service import (
    SkillInstallBatchResult,
    SkillInstallCommitManyRequest,
    SkillInstallCommitRequest,
    SkillInstallCommitResult,
)
from app.tools import skill_install

_CLAIM = {"approval_id": "sub-ns:skill_install:call-1", "thread_id": "parent-1"}


class _Service:
    def __init__(self, error: Exception | None = None) -> None:
        self.requests: list = []
        self.error = error

    async def commit(self, request):
        self.requests.append(request)
        if self.error:
            raise self.error
        return SkillInstallCommitResult(installed=True, name="demo", candidate_hash="h1", synced_count=1)

    async def commit_many(self, request):
        self.requests.append(request)
        return SkillInstallBatchResult(installed=["demo"], bundle_id=None)


def _run_config(metadata: dict) -> dict:
    return {"metadata": metadata, "configurable": {"thread_id": "sub-ns"}}


@pytest.fixture
def turn_context():
    tokens = (current_thread_id.set("ctx-thread"), current_turn_id.set("turn-1"), current_stream_id.set("stream-1"))
    yield
    current_stream_id.reset(tokens[2])
    current_turn_id.reset(tokens[1])
    current_thread_id.reset(tokens[0])


@pytest.mark.asyncio
async def test_commit_carries_injected_claim_and_turn(monkeypatch, turn_context) -> None:
    service = _Service()
    monkeypatch.setattr(skill_install, "_service", lambda: service)
    metadata = {SKILL_INSTALL_APPROVAL_METADATA_KEY: _CLAIM, "parent_thread_id": "parent-1", "thread_id": "sub-ns"}

    output = await skill_install.SkillInstallTool().ainvoke(
        {
            "action_name": "安装",
            "action": "commit",
            "preview_token": "p1",
            "candidate_id": "c1",
            "candidate_hash": "h1",
        },
        config=_run_config(metadata),
    )

    assert json.loads(output)["installed"] is True
    request: SkillInstallCommitRequest = service.requests[0]
    assert (request.approval_id, request.thread_id, request.turn_id) == (_CLAIM["approval_id"], "parent-1", "turn-1")


@pytest.mark.asyncio
async def test_auto_allowed_batch_commit_still_reports_parent_thread_and_stream_fallback(monkeypatch) -> None:
    service = _Service()
    monkeypatch.setattr(skill_install, "_service", lambda: service)
    token = current_stream_id.set("stream-9")
    try:
        await skill_install.SkillInstallTool().ainvoke(
            {"action_name": "安装", "action": "commit", "preview_token": "p1", "candidate_ids": ["c1"]},
            config=_run_config({"parent_thread_id": "parent-1"}),
        )
    finally:
        current_stream_id.reset(token)

    request: SkillInstallCommitManyRequest = service.requests[0]
    dumped = request.model_dump(mode="json", by_alias=True)
    assert "approvalId" not in dumped
    assert dumped["threadId"] == "parent-1"
    assert dumped["turnId"] == "stream-9"


@pytest.mark.asyncio
async def test_gate_rejection_becomes_actionable_receipt_and_drops_preview(monkeypatch, turn_context) -> None:
    request = httpx.Request("POST", "http://127.0.0.1/secure/skills/install/commit")
    body = {"code": CODE_MISSING, "message": "x", "retryable": False, "reason": REASON_PROFILE_INSUFFICIENT}
    error = httpx.HTTPStatusError("403", request=request, response=httpx.Response(403, json=body, request=request))
    monkeypatch.setattr(skill_install, "_service", lambda: _Service(error))
    skill_install._PREVIEW_APPROVAL_CACHE["p1"] = {}

    output = await skill_install.SkillInstallTool().ainvoke(
        {
            "action_name": "安装",
            "action": "commit",
            "preview_token": "p1",
            "candidate_id": "c1",
            "candidate_hash": "h1",
        },
        config=_run_config({}),
    )

    assert output.startswith(f"Error: {CODE_MISSING}: ")
    assert "不要重试" in output and "(retryable=false)" in output
    assert "p1" not in skill_install._PREVIEW_APPROVAL_CACHE


@pytest.mark.asyncio
async def test_other_gateway_errors_still_raise(monkeypatch, turn_context) -> None:
    request = httpx.Request("POST", "http://127.0.0.1/secure/skills/install/commit")
    response = httpx.Response(502, json={"code": "SKILL_INSTALL_DOWNLOAD_FAILED"}, request=request)
    monkeypatch.setattr(
        skill_install, "_service", lambda: _Service(httpx.HTTPStatusError("502", request=request, response=response))
    )

    with pytest.raises(httpx.HTTPStatusError):
        await skill_install.SkillInstallTool()._arun(
            action_name="安装", action="commit", preview_token="p1", candidate_id="c1", candidate_hash="h1"
        )


def test_claim_fields_are_omitted_when_empty() -> None:
    request = SkillInstallCommitRequest(preview_token="p", candidate_id="c", candidate_hash="h")
    assert request.model_dump(mode="json") == {"preview_token": "p", "candidate_id": "c", "candidate_hash": "h"}
    batch = SkillInstallCommitManyRequest(preview_token="p", candidate_ids=["c"], approval_id="a", turn_id="t")
    assert batch.model_dump(mode="json", by_alias=True) == {
        "previewToken": "p",
        "candidateIds": ["c"],
        "bundle": None,
        "approvalId": "a",
        "turnId": "t",
    }
