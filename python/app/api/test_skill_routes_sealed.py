from __future__ import annotations

import pytest

from app.api import skill_routes
from app.api.transport import pipe_scope
from app.skills.registry import SkillMetadata, SkillRegistry


def test_sealed_metadata_cannot_point_at_local_skill_content() -> None:
    with pytest.raises(ValueError, match="cannot contain local content"):
        SkillMetadata(
            name="sealed-demo",
            description="remote only",
            content_delivery="dab_protected",
            source_path="C:/skills/sealed-demo",
        )


class _Request:
    """只带鉴权看的 scope：经管道进来，`internal` 为真表示宿主自己发的（`api.transport`）。"""

    def __init__(self, *, internal: bool) -> None:
        self.scope = pipe_scope(internal=internal)


@pytest.mark.asyncio
async def test_put_managed_mounts_entries_and_lists_them_with_content_delivery(monkeypatch) -> None:
    registry = SkillRegistry()
    monkeypatch.setattr(skill_routes, "get_shared_registry", lambda: registry)
    body = skill_routes.ManagedSkillsRequest(
        company_uuid="c-1",
        entries=[
            {
                "skill_uuid": "11111111-1111-7111-8111-111111111111",
                "version_uuid": "22222222-2222-7222-8222-222222222222",
                "installation_uuid": "inst-1",
                "name": "sealed-demo",
                "description": "remote only",
                "body_access": "sealed",
                "content_delivery": "dab_protected",
                "public_meta": {"allowed_tools": ["read_file"]},
            }
        ],
    )
    result = await skill_routes.set_managed_skills(body, _Request(internal=True))
    assert result.data.mounted == 1 and result.data.company_uuid == "c-1"

    listed = await skill_routes.list_skills()
    (summary,) = listed.data
    assert summary.content_delivery == "dab_protected"
    assert summary.skill_uuid == "11111111-1111-7111-8111-111111111111"
    assert summary.source_path == "" and summary.dir_hash == ""


@pytest.mark.asyncio
async def test_put_managed_rejects_requests_relayed_for_the_frontend(monkeypatch) -> None:
    from fastapi import HTTPException

    registry = SkillRegistry()
    monkeypatch.setattr(skill_routes, "get_shared_registry", lambda: registry)
    with pytest.raises(HTTPException) as exc:
        await skill_routes.set_managed_skills(skill_routes.ManagedSkillsRequest(), _Request(internal=False))
    assert exc.value.status_code == 403
    assert registry.list_managed() == []
