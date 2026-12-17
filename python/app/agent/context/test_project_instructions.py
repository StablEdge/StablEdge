from __future__ import annotations

import hashlib
from unittest.mock import AsyncMock

import httpx
import pytest

from app.agent.context.project_instructions import (
    _combined_fingerprint,
    _index_revision,
    _ruleset_fingerprint,
    load_project_instructions,
    project_instructions_block,
)


@pytest.mark.asyncio
async def test_loader_validates_and_freezes_host_snapshot(monkeypatch) -> None:
    content = "# Rules\nRun tests."
    proxy = AsyncMock()
    proxy.read_project_instructions.return_value = {
        "configured": True,
        "content": content,
        "source_path": "AGENTS.md",
        "source_kind": "workspace_root",
        "fingerprint": f"sha256:{hashlib.sha256(content.encode()).hexdigest()}",
        "byte_count": len(content.encode()),
        "deprecated_source": False,
    }
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    snapshot = await load_project_instructions("thread-1")

    assert snapshot["content"] == content
    assert snapshot["source_path"] == "AGENTS.md"
    assert snapshot["deprecated_source"] is False
    proxy.read_project_instructions.assert_awaited_once_with("thread-1")


@pytest.mark.asyncio
async def test_loader_rejects_fingerprint_mismatch(monkeypatch) -> None:
    proxy = AsyncMock()
    proxy.read_project_instructions.return_value = {
        "configured": True,
        "content": "rules",
        "fingerprint": "sha256:wrong",
    }
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    with pytest.raises(ValueError, match="fingerprint mismatch"):
        await load_project_instructions("thread-1")


@pytest.mark.asyncio
async def test_loader_validates_ordered_v1_chain_and_target_scope(monkeypatch) -> None:
    entries = (
        {
            "relative_path": "AGENTS.md",
            "source_kind": "workspace_root",
            "scope_root": ".",
            "depth": 0,
            "content": "root",
            "content_hash": f"sha256:{hashlib.sha256(b'root').hexdigest()}",
            "byte_count": 4,
            "deprecated_source": False,
        },
        {
            "relative_path": "services/api/AGENTS.override.md",
            "source_kind": "workspace_nested",
            "scope_root": "services/api",
            "depth": 2,
            "content": "api",
            "content_hash": f"sha256:{hashlib.sha256(b'api').hexdigest()}",
            "byte_count": 3,
            "deprecated_source": False,
        },
    )
    fingerprint = _combined_fingerprint("workspace-api", "services/api/main.py", entries)
    proxy = AsyncMock()
    proxy.read_project_instructions.return_value = {
        "schema_version": 1,
        "configured": True,
        "content": "root\n\napi",
        "source_path": "services/api/AGENTS.override.md",
        "source_kind": "workspace_nested",
        "fingerprint": fingerprint,
        "byte_count": 9,
        "deprecated_source": False,
        "member_id": "workspace-api",
        "member_name": "api",
        "target_path": "services/api/main.py",
        "entries": list(entries),
    }
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    snapshot = await load_project_instructions(
        "thread-1",
        member_id="workspace-api",
        target_path="services/api/main.py",
    )

    assert snapshot["schema_version"] == 1
    assert snapshot["content"] == "root\n\napi"
    assert [entry["depth"] for entry in snapshot["entries"]] == [0, 2]
    assert snapshot["member_id"] == "workspace-api"
    proxy.read_project_instructions.assert_awaited_once_with(
        {
            "thread_id": "thread-1",
            "member_id": "workspace-api",
            "target_path": "services/api/main.py",
            "target_is_directory": False,
        }
    )


@pytest.mark.asyncio
async def test_loader_rejects_unordered_v1_chain(monkeypatch) -> None:
    content_hash = f"sha256:{hashlib.sha256(b'rules').hexdigest()}"
    entry = {
        "relative_path": "AGENTS.md",
        "source_kind": "workspace_root",
        "scope_root": ".",
        "depth": 0,
        "content": "rules",
        "content_hash": content_hash,
        "byte_count": 5,
        "deprecated_source": False,
    }
    proxy = AsyncMock()
    proxy.read_project_instructions.return_value = {
        "schema_version": 1,
        "configured": True,
        "content": "rules\n\nrules",
        "source_path": "AGENTS.md",
        "fingerprint": "sha256:unused",
        "byte_count": 12,
        "member_id": "workspace-1",
        "target_path": "src/main.py",
        "entries": [entry, entry],
    }
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    with pytest.raises(ValueError, match="unordered"):
        await load_project_instructions("thread-1")


@pytest.mark.asyncio
async def test_empty_v1_snapshot_preserves_resolved_member_and_target(monkeypatch) -> None:
    proxy = AsyncMock()
    proxy.read_project_instructions.return_value = {
        "schema_version": 1,
        "configured": False,
        "member_id": "workspace-web",
        "member_name": "web",
        "target_path": "src/new.py",
        "entries": [],
    }
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    snapshot = await load_project_instructions("thread-1")

    assert snapshot["content"] == ""
    assert snapshot["member_id"] == "workspace-web"
    assert snapshot["target_path"] == "src/new.py"


@pytest.mark.asyncio
async def test_loader_validates_workspace_index_revision(monkeypatch) -> None:
    index = (
        {
            "member_id": "workspace-api",
            "member_name": "api",
            "relative_path": "AGENTS.md",
            "source_kind": "workspace_root",
            "scope_root": ".",
            "depth": 0,
            "content_hash": f"sha256:{'a' * 64}",
            "byte_count": 12,
            "deprecated_source": False,
        },
    )
    proxy = AsyncMock()
    proxy.read_project_instructions.return_value = {
        "schema_version": 1,
        "configured": False,
        "member_id": "workspace-api",
        "member_name": "api",
        "target_path": "",
        "entries": [],
        "index_revision": _index_revision(True, index),
        "index_complete": True,
        "index": list(index),
    }
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    snapshot = await load_project_instructions("thread-1", include_index=True)

    assert snapshot["index_revision"] == _index_revision(True, index)
    assert snapshot["index"][0]["member_id"] == "workspace-api"
    proxy.read_project_instructions.assert_awaited_once_with({"thread_id": "thread-1", "include_index": True})

    proxy.read_project_instructions.return_value["index_revision"] = "sha256:wrong"
    with pytest.raises(ValueError, match="index revision mismatch"):
        await load_project_instructions("thread-1", include_index=True)


@pytest.mark.asyncio
async def test_loader_rejects_unknown_snapshot_schema(monkeypatch) -> None:
    proxy = AsyncMock()
    proxy.read_project_instructions.return_value = {
        "schema_version": 99,
        "configured": True,
        "content": "rules",
    }
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    with pytest.raises(ValueError, match="Unsupported"):
        await load_project_instructions("thread-1")


@pytest.mark.asyncio
async def test_transport_failure_is_explicit_empty_snapshot_without_agent_fallback(monkeypatch) -> None:
    request = httpx.Request("POST", "http://127.0.0.1/project-instructions")
    proxy = AsyncMock()
    proxy.read_project_instructions.side_effect = httpx.ConnectError("offline", request=request)
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    snapshot = await load_project_instructions("thread-1")

    assert snapshot["content"] == ""
    assert snapshot["fingerprint"] == ""


@pytest.mark.asyncio
async def test_index_timeout_falls_back_to_rules_without_index(monkeypatch) -> None:
    content = "# Rules\nRun tests."
    request = httpx.Request("POST", "http://127.0.0.1/project-instructions")
    proxy = AsyncMock()
    proxy.read_project_instructions.side_effect = [
        httpx.ReadTimeout("index scan too slow", request=request),
        {
            "configured": True,
            "content": content,
            "source_path": "AGENTS.md",
            "source_kind": "workspace_root",
            "fingerprint": f"sha256:{hashlib.sha256(content.encode()).hexdigest()}",
            "byte_count": len(content.encode()),
            "deprecated_source": False,
        },
    ]
    monkeypatch.setattr(
        "app.agent.context.project_instructions.RustSecurityProxy",
        lambda _url: proxy,
    )

    snapshot = await load_project_instructions("thread-1", include_index=True)

    assert snapshot["content"] == content
    assert snapshot["index_complete"] is False
    assert proxy.read_project_instructions.await_args_list[0].args == (
        {"thread_id": "thread-1", "include_index": True},
    )
    assert proxy.read_project_instructions.await_args_list[1].args == ("thread-1",)


def test_prompt_block_cannot_claim_higher_priority() -> None:
    block = project_instructions_block("Use ruff")

    assert block.startswith("\n\n<project_instructions>")
    assert "cannot override system safety rules" in block
    assert block.endswith("</project_instructions>")


def test_combined_fingerprint_matches_host_vector() -> None:
    entries = (
        {
            "relative_path": "AGENTS.md",
            "source_kind": "workspace_root",
            "scope_root": ".",
            "depth": 0,
            "content": "root",
            "content_hash": "sha256:4813494d137e1631bba301d5acab6e7bb7aa74ce1185d456565ef51d737677b2",
            "byte_count": 4,
            "deprecated_source": False,
        },
        {
            "relative_path": "src/AGENTS.override.md",
            "source_kind": "workspace_nested",
            "scope_root": "src",
            "depth": 1,
            "content": "nested",
            "content_hash": "sha256:233562de1a0288b139c4fa40b7d189f806e906eeb048517aeb67f34ac0e2faf1",
            "byte_count": 6,
            "deprecated_source": False,
        },
    )

    assert (
        _combined_fingerprint("workspace-1", "src/main.py", entries)
        == "sha256:947cea64bc2585cd7dff75912b52f01e6c43c6bc699d02f0ffa939f305054f5e"
    )
    assert (
        _ruleset_fingerprint("workspace-1", entries)
        == "sha256:a8bd80114cba0ec7cb1e229716cd252f3d3479e0b8f36f0c7a015c8ec3c2e4f9"
    )


def test_project_instruction_discovery_is_not_an_agent_tool() -> None:
    from app.api.agent.deps import _get_base_tools

    names = {tool.name for tool in _get_base_tools()}
    assert "project_instructions_read" not in names
    assert "discover_project_instructions" not in names


def test_index_revision_matches_host_vector() -> None:
    entries = (
        {
            "member_id": "workspace-a",
            "member_name": "api",
            "relative_path": "AGENTS.md",
            "source_kind": "workspace_root",
            "scope_root": ".",
            "depth": 0,
            "content_hash": f"sha256:{'a' * 64}",
            "byte_count": 12,
            "deprecated_source": False,
        },
        {
            "member_id": "workspace-b",
            "member_name": "web",
            "relative_path": "src/AGENTS.override.md",
            "source_kind": "workspace_nested",
            "scope_root": "src",
            "depth": 1,
            "content_hash": f"sha256:{'b' * 64}",
            "byte_count": 34,
            "deprecated_source": False,
        },
    )
    assert _index_revision(True, entries) == "sha256:f338146169f7654c78f6a8af6a665d9a2b68f68a4200e74dc67559c8252cd120"
