from __future__ import annotations

import hashlib

import pytest

from app.agent.context.project_instructions import (
    _ruleset_fingerprint,
    project_instruction_bundle_fingerprint,
)
from app.agent.services.project_instruction_preflight import (
    _tool_targets,
    refresh_project_instructions_after_proposal,
)
from app.primitives.messages import ToolMessage
from app.runtime.context import current_thread_id


def _snapshot(*, target_path: str, rule_path: str, content: str) -> dict:
    content_hash = f"sha256:{hashlib.sha256(content.encode()).hexdigest()}"
    scope_root = rule_path.rsplit("/", 1)[0] if "/" in rule_path else "."
    entry = {
        "relative_path": rule_path,
        "source_kind": "workspace_nested",
        "scope_root": scope_root,
        "depth": rule_path.count("/"),
        "content": content,
        "content_hash": content_hash,
        "byte_count": len(content.encode()),
        "deprecated_source": False,
    }
    revision = _ruleset_fingerprint("workspace-a", (entry,))
    return {
        "schema_version": 1,
        "content": content,
        "fingerprint": f"target:{target_path}",
        "source_path": rule_path,
        "source_kind": entry["source_kind"],
        "byte_count": entry["byte_count"],
        "deprecated_source": False,
        "member_id": "workspace-a",
        "member_name": "a",
        "target_path": target_path,
        "entries": (entry,),
        "ruleset_fingerprint": revision,
        "ruleset_revision": revision,
        "index_revision": "",
        "index_complete": True,
        "index": (),
    }


def _state(snapshot: dict) -> dict:
    bundle = project_instruction_bundle_fingerprint([snapshot])
    return {
        "project_agent_instructions": snapshot["content"],
        "project_agent_instructions_fingerprint": bundle,
        "project_instruction_active_snapshots": [snapshot],
        "project_instruction_active_bundle_fingerprint": bundle,
        "project_instruction_index": [],
        "project_instruction_index_revision": "",
        "project_instruction_index_complete": True,
        "project_instruction_refresh_count": 0,
    }


def test_rule_proposal_target_uses_member_qualified_preflight_path() -> None:
    targets = _tool_targets(
        {
            "name": "rule_proposal",
            "args": {
                "action": "propose",
                "member_id": "workspace-api",
                "target_path": "services/api/AGENTS.override.md",
            },
        }
    )
    assert [(target.path, target.is_directory) for target in targets] == [
        ("workspace-api:/services/api/AGENTS.override.md", False)
    ]


@pytest.mark.asyncio
async def test_applied_rule_proposal_refreshes_scope_before_next_model_call(monkeypatch) -> None:
    baseline = _snapshot(target_path="", rule_path="AGENTS.md", content="root rule")
    refreshed = _snapshot(
        target_path="services/api/AGENTS.md",
        rule_path="services/api/AGENTS.md",
        content="new nested rule",
    )
    refreshed["index_revision"] = "sha256:index"
    refreshed["index"] = (
        {
            "member_id": "workspace-a",
            "member_name": "a",
            "relative_path": "services/api/AGENTS.md",
            "source_kind": "workspace_nested",
            "scope_root": "services/api",
            "depth": 2,
            "content_hash": refreshed["entries"][0]["content_hash"],
            "byte_count": len("new nested rule"),
            "deprecated_source": False,
        },
    )

    async def fake_load(*_args, **_kwargs):
        return refreshed

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    token = current_thread_id.set("thread-1")
    try:
        update = await refresh_project_instructions_after_proposal(
            _state(baseline),
            [
                (
                    ToolMessage(content="ok", tool_call_id="call-1"),
                    {
                        "tool_name": "rule_proposal",
                        "success": True,
                        "output": (
                            '{"status":"applied","member_id":"workspace-a","target_path":"services/api/AGENTS.md"}'
                        ),
                    },
                )
            ],
            {},
        )
    finally:
        current_thread_id.reset(token)

    assert "new nested rule" in update["project_agent_instructions"]
    assert update["project_instruction_index_revision"] == "sha256:index"
