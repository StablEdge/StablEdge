from __future__ import annotations

import json

import pytest

from app.security_proxy import RustSecurityProxy
from app.skills.constants import SKILL_INSTALL_COMMIT_MANY_ROUTE
from app.skills.install_service import (
    SkillBundleDraft,
    SkillInstallBatchResult,
    SkillInstallCommitManyRequest,
)
from app.tools import skill_install
from app.tools.skill_install import SkillInstallToolInput, build_skill_install_approval_input


def _cache_preview(token: str) -> None:
    skill_install._PREVIEW_APPROVAL_CACHE[token] = {
        "source": {"type": "local_directory", "path": "C:/packs/demo"},
        "source_type": "local_directory",
        "source_trust": "local",
        "source_hash": "1234567890abcdef",
        "risks": [{"code": "R0", "level": "info", "message": "source"}],
        "candidates": [
            {
                "candidate_id": "c1",
                "candidate_hash": "h1",
                "metadata": {"name": "alpha"},
                "files": [{"path": "SKILL.md", "size": 1}, {"path": "a.md", "size": 2}],
                "risks": [{"code": "R1", "level": "warning", "message": "script"}],
            },
            {
                "candidate_id": "c2",
                "candidate_hash": "h2",
                "metadata": {"name": "beta"},
                "files": [{"path": "SKILL.md", "size": 3}],
                "risks": [],
            },
        ],
    }


def test_schema_exposes_batch_fields() -> None:
    schema = SkillInstallToolInput.model_json_schema()
    assert "candidate_ids" in schema["properties"]
    assert "bundle_name" in schema["properties"]


def test_batch_approval_summarizes_each_candidate_and_totals() -> None:
    _cache_preview("secret-token")
    try:
        summary = build_skill_install_approval_input(
            {
                "action": "commit",
                "action_name": "安装合集",
                "preview_token": "secret-token",
                "candidate_ids": ["c1", "c2"],
                "bundle_name": "demo-pack",
            }
        )
    finally:
        skill_install._PREVIEW_APPROVAL_CACHE.clear()

    assert summary["bundle_name"] == "demo-pack"
    assert summary["candidate_count"] == 2
    assert summary["total_file_count"] == 3
    assert [item["name"] for item in summary["candidates"]] == ["alpha", "beta"]
    assert [item["file_count"] for item in summary["candidates"]] == [2, 1]
    assert summary["candidates"][0]["risks"][0]["code"] == "R1"
    assert summary["risks"][0]["code"] == "R0"
    assert "secret-token" not in json.dumps(summary, ensure_ascii=False)


def test_approval_prefers_host_file_count_over_truncated_list() -> None:
    _cache_preview("secret-token")
    truncated = skill_install._PREVIEW_APPROVAL_CACHE["secret-token"]["candidates"][0]
    truncated.update({"file_count": 50000, "files_truncated": True})
    request = {"action": "commit", "preview_token": "secret-token"}
    try:
        single = build_skill_install_approval_input({**request, "candidate_id": "c1"})
        batch = build_skill_install_approval_input({**request, "candidate_ids": ["c1", "c2"]})
    finally:
        skill_install._PREVIEW_APPROVAL_CACHE.clear()

    assert single["candidate"]["file_count"] == 50000
    assert len(single["candidate"]["files"]) == 2
    assert [item["file_count"] for item in batch["candidates"]] == [50000, 1]
    assert batch["total_file_count"] == 50001


def test_batch_request_serializes_camel_case() -> None:
    request = SkillInstallCommitManyRequest(
        preview_token="p1",
        candidate_ids=["c1"],
        bundle=SkillBundleDraft(name="pack"),
    )
    assert request.model_dump(mode="json", by_alias=True) == {
        "previewToken": "p1",
        "candidateIds": ["c1"],
        "bundle": {"name": "pack"},
    }
    parsed = SkillInstallBatchResult.model_validate({"installed": ["a"], "bundleId": "b1"})
    assert parsed.bundle_id == "b1"


@pytest.mark.asyncio
async def test_proxy_posts_batch_to_commit_many_route(monkeypatch) -> None:
    proxy = RustSecurityProxy("http://127.0.0.1:1234")
    calls = []

    async def fake_post(route, payload, timeout):
        calls.append((route, payload))
        return {"installed": ["alpha", "beta"], "bundleId": None}

    monkeypatch.setattr(proxy, "_post_json", fake_post)
    result = await proxy.skill_install_commit_many(
        SkillInstallCommitManyRequest(preview_token="p1", candidate_ids=["c1", "c2"])
    )

    assert calls == [
        (
            SKILL_INSTALL_COMMIT_MANY_ROUTE,
            {"previewToken": "p1", "candidateIds": ["c1", "c2"], "bundle": None},
        )
    ]
    assert result.installed == ["alpha", "beta"]
    assert result.bundle_id is None


@pytest.mark.asyncio
async def test_tool_batch_commit_uses_commit_many(monkeypatch) -> None:
    captured: list[SkillInstallCommitManyRequest] = []

    class _Service:
        async def commit_many(self, request):
            captured.append(request)
            return SkillInstallBatchResult(installed=["alpha"], bundle_id="b1")

    monkeypatch.setattr(skill_install, "_service", lambda: _Service())
    skill_install._PREVIEW_APPROVAL_CACHE["p1"] = {}
    output = await skill_install.SkillInstallTool()._arun(
        action_name="安装",
        action="commit",
        preview_token="p1",
        candidate_ids=["c1"],
        bundle_name="  pack  ",
    )

    assert json.loads(output) == {"installed": ["alpha"], "bundle_id": "b1"}
    assert captured[0].bundle is not None
    assert captured[0].bundle.name == "pack"
    assert "p1" not in skill_install._PREVIEW_APPROVAL_CACHE
