from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api import skill_routes
from app.api.transport import FORBIDDEN_STATUS, pipe_scope
from app.config import config
from app.security_proxy import RustSecurityProxy
from app.skills.constants import (
    SKILL_INSTALL_COMMIT_ROUTE,
    SKILL_INSTALL_PREVIEW_ROUTE,
    SKILL_INSTALL_RESCAN_ROUTE,
)
from app.skills.install_service import (
    LocalDirectorySource,
    SkillInstallCandidate,
    SkillInstallCommitRequest,
    SkillInstallCommitResult,
    SkillInstallMetadata,
    SkillInstallPreviewRequest,
    SkillInstallPreviewResult,
    SkillInstallService,
    SkillInstallValidateRequest,
    SkillInstallValidationError,
    SkillInstallValidationResult,
)


@pytest.fixture(autouse=True)
def _skill_scopes(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "skills_dir", str(tmp_path))
    monkeypatch.setattr(config, "cache_dir", str(tmp_path))


class _Proxy:
    async def skill_install_preview(self, request):
        return SkillInstallPreviewResult(
            preview_token="preview-1",
            expires_at=123,
            source_type=request.source.type,
            source_hash="source123",
            source_trust="local",
            install_root="C:/skills/user",
            candidates=[
                SkillInstallCandidate(
                    candidate_id="candidate-1",
                    relative_path=".",
                    candidate_hash="abc123",
                    metadata=SkillInstallMetadata(
                        name="demo",
                        description="Demo skill",
                    ),
                    files=[],
                    risks=[],
                )
            ],
            risks=[],
        )

    async def skill_install_commit(self, request):
        return SkillInstallCommitResult(
            name="demo",
            installed=True,
            candidate_hash=request.candidate_hash,
            synced_count=1,
        )

    async def skill_install_rescan(self):
        return 3


@pytest.mark.asyncio
async def test_preview_uses_typed_host_contract() -> None:
    result = await SkillInstallService(_Proxy()).preview(
        SkillInstallPreviewRequest(source=LocalDirectorySource(type="local_directory", path="C:/demo"))
    )

    assert result.candidates[0].metadata.name == "demo"
    assert result.candidates[0].candidate_hash == "abc123"


@pytest.mark.asyncio
async def test_commit_and_rescan_are_typed_proxy_calls() -> None:
    service = SkillInstallService(_Proxy())
    committed = await service.commit(
        SkillInstallCommitRequest(
            preview_token="preview-1",
            candidate_id="candidate-1",
            candidate_hash="abc123",
        )
    )

    assert committed.installed is True
    assert await service.rescan() == 3


def test_validate_reuses_loader_and_restricts_candidate_to_cache(tmp_path) -> None:
    candidate = tmp_path / "skill_install" / "preview" / "demo"
    candidate.mkdir(parents=True)
    (candidate / "SKILL.md").write_text(
        "---\nname: demo\ndescription: Demo skill\nversion: '1.2'\n---\nbody",
        encoding="utf-8",
    )

    result = SkillInstallService(_Proxy()).validate(SkillInstallValidateRequest(candidate_path=str(candidate)))

    assert result.metadata.name == "demo"
    assert result.metadata.version == "1.2"


def test_validate_accepts_cursor_compatible_plain_description(tmp_path) -> None:
    candidate = tmp_path / "skill_install" / "preview" / "assess-enterprise-data-foundation"
    candidate.mkdir(parents=True)
    description = "Run stage one of the enterprise AI classroom workflow: accept ordinary company materials"
    (candidate / "SKILL.md").write_text(
        f"---\nname: assess-enterprise-data-foundation\ndescription: {description}\n---\n# Stage one",
        encoding="utf-8",
    )

    result = SkillInstallService(_Proxy()).validate(SkillInstallValidateRequest(candidate_path=str(candidate)))

    assert result.metadata.name == "assess-enterprise-data-foundation"
    assert result.metadata.description == description


def test_validate_rejects_path_outside_host_cache(tmp_path) -> None:
    with pytest.raises(SkillInstallValidationError):
        SkillInstallService(_Proxy()).validate(
            SkillInstallValidateRequest(
                candidate_path=str(tmp_path.parent / "outside"),
            )
        )


def test_validate_rejects_invalid_progressive_candidate(tmp_path) -> None:
    candidate = tmp_path / "skill_install" / "preview" / "invalid-progressive"
    candidate.mkdir(parents=True)
    (candidate / "SKILL.md").write_text(
        "---\n"
        "name: demo\n"
        "description: Demo skill\n"
        "progressive:\n"
        "  always: [missing]\n"
        "resources:\n"
        "  - path: ../secret.md\n"
        "    role: reference\n"
        "---\n"
        "## Body {#body}\ntext",
        encoding="utf-8",
    )

    with pytest.raises(SkillInstallValidationError, match="invalid Progressive"):
        SkillInstallService(_Proxy()).validate(SkillInstallValidateRequest(candidate_path=str(candidate)))


@pytest.mark.asyncio
async def test_security_proxy_uses_snake_case_gateway_contract(monkeypatch) -> None:
    proxy = RustSecurityProxy("http://127.0.0.1:1234")
    calls = []

    async def fake_post(route, payload, timeout):
        calls.append((route, payload, timeout))
        if route == SKILL_INSTALL_PREVIEW_ROUTE:
            return {
                "preview_token": "preview-1",
                "expires_at": 123,
                "source_type": "local_directory",
                "source_hash": "source123",
                "source_trust": "local",
                "install_root": "C:/skills/user",
                "candidates": [],
                "risks": [],
                "publisher": None,
                "signature": None,
            }
        if route == SKILL_INSTALL_COMMIT_ROUTE:
            return {
                "name": "demo",
                "installed": True,
                "candidate_hash": payload["candidate_hash"],
                "synced_count": 1,
            }
        return 1

    monkeypatch.setattr(proxy, "_post_json", fake_post)
    await proxy.skill_install_preview(
        SkillInstallPreviewRequest(source=LocalDirectorySource(type="local_directory", path="C:/demo"))
    )
    await proxy.skill_install_commit(
        SkillInstallCommitRequest(
            preview_token="preview-1",
            candidate_id="candidate-1",
            candidate_hash="abc123",
        )
    )
    await proxy.skill_install_rescan()

    assert [call[0] for call in calls] == [
        SKILL_INSTALL_PREVIEW_ROUTE,
        SKILL_INSTALL_COMMIT_ROUTE,
        SKILL_INSTALL_RESCAN_ROUTE,
    ]
    assert calls[1][1] == {
        "preview_token": "preview-1",
        "candidate_id": "candidate-1",
        "candidate_hash": "abc123",
    }


@pytest.mark.asyncio
async def test_validate_route_rejects_calls_not_from_the_host_itself() -> None:
    """前端经宿主代发的（管道但非 internal）和不经管道的都拒。"""
    request = SkillInstallValidateRequest(candidate_path="C:/demo")

    for scope in (pipe_scope(internal=False), {}):
        with pytest.raises(HTTPException) as exc_info:
            await skill_routes.validate_skill_install(request, SimpleNamespace(scope=scope))
        assert exc_info.value.status_code == FORBIDDEN_STATUS


@pytest.mark.asyncio
async def test_validate_route_accepts_host_internal_calls(monkeypatch) -> None:
    class _Service:
        def validate(self, req):
            return SkillInstallValidationResult(metadata=SkillInstallMetadata(name="demo"))

    monkeypatch.setattr(skill_routes, "_install_service", lambda: _Service())
    request = SkillInstallValidateRequest(candidate_path="C:/demo")

    result = await skill_routes.validate_skill_install(request, SimpleNamespace(scope=pipe_scope(internal=True)))

    assert result.data.metadata.name == "demo"
