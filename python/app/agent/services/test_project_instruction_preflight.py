from __future__ import annotations

import asyncio
import hashlib

import httpx
import pytest

from app.agent.context.project_instructions import (
    _ruleset_fingerprint,
    project_instruction_bundle_fingerprint,
)
from app.agent.nodes.tool_node import make_tool_node
from app.agent.services.project_instruction_preflight import (
    PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED,
    PROJECT_INSTRUCTIONS_REFRESH_REQUIRED,
    PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY,
    REFRESHED_RULES_TAG,
    ProjectInstructionPreflight,
    _shell_scope_targets,
    _tool_targets,
    preflight_project_instructions,
    project_instruction_child_snapshot,
    revalidate_project_instruction_mutation,
    update_project_instruction_shell_scopes,
)
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_project_instructions, current_thread_id


def _snapshot(
    *,
    member_id: str = "workspace-a",
    target_path: str = "",
    rule_path: str = "AGENTS.md",
    content: str = "root rule",
) -> dict:
    content_hash = f"sha256:{hashlib.sha256(content.encode()).hexdigest()}"
    depth = rule_path.count("/") if "/" in rule_path else 0
    scope_root = rule_path.rsplit("/", 1)[0] if "/" in rule_path else "."
    entry = {
        "relative_path": rule_path,
        "source_kind": "workspace_nested" if depth else "workspace_root",
        "scope_root": scope_root,
        "depth": depth,
        "content": content,
        "content_hash": content_hash,
        "byte_count": len(content.encode()),
        "deprecated_source": False,
    }
    entries = (entry,)
    ruleset_revision = _ruleset_fingerprint(member_id, entries)
    return {
        "schema_version": 1,
        "content": content,
        "fingerprint": f"target:{target_path}",
        "source_path": rule_path,
        "source_kind": entry["source_kind"],
        "byte_count": entry["byte_count"],
        "deprecated_source": False,
        "member_id": member_id,
        "member_name": member_id.removeprefix("workspace-"),
        "target_path": target_path,
        "entries": entries,
        "ruleset_fingerprint": ruleset_revision,
        "ruleset_revision": ruleset_revision,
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


@pytest.mark.asyncio
async def test_first_touch_returns_refreshed_rules_in_tool_result_then_retry_passes(monkeypatch) -> None:
    root = _snapshot()
    nested = _snapshot(
        target_path="services/api/main.py",
        rule_path="services/api/AGENTS.md",
        content="api only",
    )

    async def fake_load(_thread_id: str, **_kwargs):
        return nested

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    thread_token = current_thread_id.set("thread-a")
    snapshot_token = current_project_instructions.set(root)
    try:
        call = {
            "id": "call-1",
            "name": "text_file",
            "args": {"action": "modify", "path": "services/api/main.py"},
        }
        first = await preflight_project_instructions([call], _state(root))
        assert first.refresh_required
        assert PROJECT_INSTRUCTIONS_REFRESH_REQUIRED in first.rejected[0][0].content
        assert first.rejected[0][1]["retryable"] is True
        assert "原参数重新调用" in first.rejected[0][1]["retry_instruction"]
        assert "无需另行读取 AGENTS.md" in first.rejected[0][0].content
        assert REFRESHED_RULES_TAG in first.rejected[0][1]["retry_instruction"]
        rules_block = f"<{REFRESHED_RULES_TAG}>\napi only\n</{REFRESHED_RULES_TAG}>"
        assert first.rejected[0][0].content.endswith(rules_block)
        assert first.rejected[0][1]["output"].endswith(rules_block)
        assert first.state_update["project_agent_instructions"] == "api only"

        refreshed_state = {**_state(root), **first.state_update}
        second = await preflight_project_instructions([call], refreshed_state)
        assert not second.refresh_required
        assert not second.rejected
    finally:
        current_project_instructions.reset(snapshot_token)
        current_thread_id.reset(thread_token)


def _empty_snapshot(*, member_id: str = "workspace-a", target_path: str = ".") -> dict:
    ruleset_revision = _ruleset_fingerprint(member_id, ())
    return {
        "schema_version": 1,
        "content": "",
        "fingerprint": f"target:{target_path}",
        "source_path": "",
        "source_kind": "none",
        "byte_count": 0,
        "deprecated_source": False,
        "member_id": member_id,
        "member_name": member_id.removeprefix("workspace-"),
        "target_path": target_path,
        "entries": (),
        "ruleset_fingerprint": ruleset_revision,
        "ruleset_revision": ruleset_revision,
        "index_revision": "",
        "index_complete": True,
        "index": (),
    }


@pytest.mark.asyncio
async def test_scope_chain_with_extra_empty_scope_passes_without_refresh(monkeypatch) -> None:
    root = _snapshot()
    extra_empty = _empty_snapshot(target_path="empty_dir/file.txt")

    async def fake_load(_thread_id: str, **kwargs):
        tool_path = str(kwargs.get("tool_path") or "")
        if tool_path == "empty_dir/file.txt":
            return extra_empty
        return _snapshot(target_path=tool_path)

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    thread_token = current_thread_id.set("thread-a")
    try:
        calls = [
            {"id": "c1", "name": "text_file", "args": {"action": "read", "path": "AGENTS.md"}},
            {"id": "c2", "name": "text_file", "args": {"action": "read", "path": "empty_dir/file.txt"}},
        ]
        result = await preflight_project_instructions(calls, _state(root))
        assert not result.refresh_required
        assert not result.rejected
        assert result.state_update == {}
    finally:
        current_thread_id.reset(thread_token)


@pytest.mark.asyncio
async def test_changed_rule_content_still_requires_refresh(monkeypatch) -> None:
    root = _snapshot()
    changed = _snapshot(content="root rule v2")

    async def fake_load(_thread_id: str, **_kwargs):
        return changed

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    thread_token = current_thread_id.set("thread-a")
    try:
        call = {"id": "c1", "name": "text_file", "args": {"action": "modify", "path": "AGENTS.md"}}
        first = await preflight_project_instructions([call], _state(root))
        assert first.refresh_required
        assert first.state_update["project_agent_instructions"] == "root rule v2"
        refreshed_state = {**_state(root), **first.state_update}
        second = await preflight_project_instructions([call], refreshed_state)
        assert not second.refresh_required
        assert not second.rejected
    finally:
        current_thread_id.reset(thread_token)


@pytest.mark.asyncio
async def test_transient_host_error_is_retried_then_passes(monkeypatch) -> None:
    root = _snapshot()
    attempts = 0

    def _status_error(status: int) -> httpx.HTTPStatusError:
        request = httpx.Request("POST", "http://localhost/secure/project-instructions/read")
        response = httpx.Response(status, json={"error": {"type": "E", "message": "boom"}}, request=request)
        return httpx.HTTPStatusError("err", request=request, response=response)

    async def fake_load(_thread_id: str, **_kwargs):
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            raise _status_error(500)
        return root

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    thread_token = current_thread_id.set("thread-a")
    try:
        call = {"id": "c1", "name": "text_file", "args": {"action": "read", "path": "AGENTS.md"}}
        result = await preflight_project_instructions([call], _state(root))
        assert not result.refresh_required
        assert not result.rejected
        assert attempts == 3
    finally:
        current_thread_id.reset(thread_token)


@pytest.mark.asyncio
async def test_non_transient_host_error_rejects_with_host_detail(monkeypatch) -> None:
    root = _snapshot()
    attempts = 0

    async def fake_load(_thread_id: str, **_kwargs):
        nonlocal attempts
        attempts += 1
        request = httpx.Request("POST", "http://localhost/secure/project-instructions/read")
        response = httpx.Response(
            400,
            json={"error": {"type": "Validation", "message": "PROJECT_INSTRUCTIONS_TARGET_INVALID: bad"}},
            request=request,
        )
        raise httpx.HTTPStatusError("err", request=request, response=response)

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    thread_token = current_thread_id.set("thread-a")
    try:
        call = {"id": "c1", "name": "text_file", "args": {"action": "read", "path": "AGENTS.md"}}
        result = await preflight_project_instructions([call], _state(root))
        assert not result.refresh_required
        assert result.rejected
        content = result.rejected[0][0].content
        assert PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED in content
        assert "target_invalid" in content
        assert attempts == 1
    finally:
        current_thread_id.reset(thread_token)


@pytest.mark.asyncio
async def test_sibling_switch_replaces_prior_scope_and_multi_path_is_bounded(monkeypatch) -> None:
    api = _snapshot(
        target_path="services/api/a.py",
        rule_path="services/api/AGENTS.md",
        content="api only",
    )
    web = _snapshot(
        target_path="services/web/b.py",
        rule_path="services/web/AGENTS.md",
        content="web only",
    )

    async def fake_load(_thread_id: str, **kwargs):
        return web if "web" in str(kwargs.get("tool_path")) else api

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    token = current_thread_id.set("thread-a")
    try:
        calls = [
            {
                "id": "api",
                "name": "text_file",
                "args": {"action": "read", "path": "services/api/a.py"},
            },
            {
                "id": "web",
                "name": "office",
                "args": {"action": "apply_changes", "path": "services/web/b.docx"},
            },
        ]
        result = await preflight_project_instructions(calls, _state(api))
        content = result.state_update["project_agent_instructions"]
        assert "api only" in content and "web only" in content
        assert content.count("<project_instruction_scope ") == 2

        # 已生效作用域含 api + web：只回到 web 是子集，放行且保留已生效作用域。
        web_only = await preflight_project_instructions([calls[1]], {**_state(api), **result.state_update})
        assert not web_only.refresh_required
        assert not web_only.rejected
        assert web_only.state_update == {}

        # 只生效 api 时切到 web：web 规则未生效，必须刷新并替换为 web 作用域。
        switched = await preflight_project_instructions([calls[1]], _state(api))
        assert switched.refresh_required
        assert switched.state_update["project_agent_instructions"] == "web only"
        assert "api only" not in switched.state_update["project_agent_instructions"]
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_multi_target_resolution_is_normalized_and_bounded(monkeypatch) -> None:
    root = _snapshot()
    active = 0
    maximum = 0
    calls = 0

    async def fake_load(_thread_id: str, **_kwargs):
        nonlocal active, maximum, calls
        calls += 1
        active += 1
        maximum = max(maximum, active)
        await asyncio.sleep(0)
        active -= 1
        return root

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    token = current_thread_id.set("thread-a")
    try:
        paths = [f"images/{index}.png" for index in range(20)]
        paths.append("images/./0.png")
        result = await preflight_project_instructions(
            [{"id": "images", "name": "analyze_images", "args": {"paths": paths}}],
            _state(root),
        )
        assert not result.refresh_required
        assert calls == 20
        assert maximum == 6
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_explicit_directory_target_collapses_descendant_files(monkeypatch) -> None:
    root = _snapshot()
    loaded: list[str] = []

    async def fake_load(_thread_id: str, **kwargs):
        loaded.append(str(kwargs.get("tool_path")))
        return root

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    token = current_thread_id.set("thread-a")
    try:
        result = await preflight_project_instructions(
            [
                {
                    "id": "shell",
                    "name": "terminal",
                    "args": {"action": "execute", "working_directory": "services/api"},
                },
                {
                    "id": "file",
                    "name": "text_file",
                    "args": {"action": "read", "path": "services/api/main.py"},
                },
            ],
            _state(root),
        )
        assert not result.refresh_required
        assert loaded == ["services/api"]
    finally:
        current_thread_id.reset(token)


def test_path_registry_covers_files_search_shell_office_and_batch_images() -> None:
    assert _tool_targets({"name": "terminal", "args": {"action": "execute", "working_directory": "api:/src"}})[
        0
    ].is_directory
    assert _tool_targets({"name": "text_file", "args": {"action": "search", "path": "src"}})[0].is_directory
    assert _tool_targets({"name": "office", "args": {"path": "a.docx"}})[0].path == "a.docx"
    assert len(_tool_targets({"name": "analyze_images", "args": {"paths": ["a.png", "b.png"]}})) == 2
    shell_call = {
        "name": "terminal",
        "args": {"action": "execute", "command": 'cd "services/api"; git status'},
    }
    assert _shell_scope_targets(shell_call, {})[0].path == "services/api"
    indexed = {
        "project_instruction_index": [
            {
                "member_name": "api",
                "scope_root": "services/api",
            }
        ]
    }
    hinted = _shell_scope_targets(
        {
            "name": "terminal",
            "args": {"action": "execute", "command": "rg TODO services/api/src"},
        },
        indexed,
    )
    assert hinted[-1].path == "api:/services/api"


@pytest.mark.asyncio
async def test_preflight_failure_is_fail_closed_and_uses_parent_thread(monkeypatch) -> None:
    observed: list[str] = []

    async def fake_load(thread_id: str, **_kwargs):
        observed.append(thread_id)
        raise RuntimeError("offline")

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    token = current_thread_id.set("child-thread")
    try:
        call = {
            "id": "call-1",
            "name": "terminal",
            "args": {"action": "execute", "working_directory": "."},
        }
        result = await preflight_project_instructions(
            [call],
            _state(_snapshot()),
            {"metadata": {"parent_thread_id": "parent-thread"}},
        )
        assert observed == ["parent-thread"]
        assert PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED in result.rejected[0][0].content
        assert not result.state_update
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_index_timeout_keeps_scoped_rules_and_converges(monkeypatch) -> None:
    nested = _snapshot(
        target_path="services/api/main.py",
        rule_path="services/api/AGENTS.md",
        content="api only",
    )
    prior_index = [{"member_id": "workspace-a", "relative_path": "AGENTS.md"}]

    async def fake_load(_thread_id: str, **kwargs):
        if kwargs.get("include_index"):
            raise httpx.ReadTimeout("index scan too slow")
        return nested

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )
    thread_token = current_thread_id.set("thread-a")
    try:
        call = {
            "id": "call-1",
            "name": "terminal",
            "args": {"action": "execute", "working_directory": "services/api"},
        }
        state = {
            **_state(_snapshot()),
            "project_instruction_index": prior_index,
            "project_instruction_index_revision": "sha256:prior",
        }
        first = await preflight_project_instructions([call], state)
        assert first.refresh_required
        assert PROJECT_INSTRUCTIONS_REFRESH_REQUIRED in first.rejected[0][0].content
        assert first.state_update["project_agent_instructions"] == "api only"
        assert first.state_update["project_instruction_index"] == prior_index
        assert first.state_update["project_instruction_index_revision"] == "sha256:prior"
        assert first.state_update["project_instruction_index_complete"] is False

        second = await preflight_project_instructions([call], {**state, **first.state_update})
        assert not second.refresh_required
        assert not second.rejected
    finally:
        current_thread_id.reset(thread_token)


@pytest.mark.asyncio
async def test_tool_node_runs_preflight_before_confirmation_or_tool_execution(monkeypatch) -> None:
    invoked = 0

    async def run_tool(action: str, path: str) -> str:
        nonlocal invoked
        invoked += 1
        return f"{action}:{path}"

    tool = StructuredTool.from_function(
        coroutine=run_tool,
        name="text_file",
        description="test",
    )
    call = {
        "id": "call-1",
        "name": "text_file",
        "args": {"action": "read", "path": "services/api/main.py"},
    }
    message = ToolMessage(
        content=f"{PROJECT_INSTRUCTIONS_REFRESH_REQUIRED}: retry",
        tool_call_id="call-1",
    )

    async def fake_preflight(_calls, _state, _config):
        return ProjectInstructionPreflight(
            True,
            [
                (
                    message,
                    {
                        "tool_call_id": "call-1",
                        "tool_name": "text_file",
                        "tool_input": call["args"],
                        "output": message.content,
                        "success": False,
                        "duration_ms": 0,
                    },
                )
            ],
            {"project_agent_instructions": "api only"},
        )

    monkeypatch.setattr(
        "app.agent.nodes.tool_node.preflight_project_instructions",
        fake_preflight,
    )
    node = make_tool_node([tool])
    result = await node(
        {
            "messages": [AIMessage(content="", tool_calls=[call])],
            "tool_results": [],
        },
        {"metadata": {}},
    )

    assert invoked == 0
    assert result["messages"][0].content.startswith(PROJECT_INSTRUCTIONS_REFRESH_REQUIRED)
    assert result["project_agent_instructions"] == "api only"


@pytest.mark.asyncio
async def test_write_revision_is_rechecked_after_approval_window(monkeypatch) -> None:
    async def fake_preflight(_calls, _state, _config):
        message = ToolMessage(
            content=f"{PROJECT_INSTRUCTIONS_REFRESH_REQUIRED}: changed",
            tool_call_id="call-1",
        )
        return ProjectInstructionPreflight(
            True,
            [
                (
                    message,
                    {
                        "tool_call_id": "call-1",
                        "tool_name": "text_file",
                        "tool_input": {},
                        "output": message.content,
                        "success": False,
                        "duration_ms": 0,
                    },
                )
            ],
            {"project_agent_instructions": "new rules"},
        )

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.preflight_project_instructions",
        fake_preflight,
    )
    error = await revalidate_project_instruction_mutation(
        {
            "id": "call-1",
            "name": "text_file",
            "args": {"action": "modify", "path": "services/api/main.py"},
        },
        {PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY: _state(_snapshot())},
        {"metadata": {}},
    )
    assert error is not None
    assert "审批或执行窗口内发生变化" in error
    assert "无需另行读取 AGENTS.md" in error
    assert "读取并遵守新规则" not in error


def test_child_snapshot_prefers_parent_scoped_runtime_over_request_context() -> None:
    root = _snapshot(content="root")
    nested = _snapshot(
        target_path="services/api/main.py",
        rule_path="services/api/AGENTS.md",
        content="api only",
    )
    nested_state = _state(nested)
    nested_state["project_instruction_index"] = [{"member_id": "workspace-a"}]
    child = project_instruction_child_snapshot(
        {PROJECT_INSTRUCTIONS_RUNTIME_METADATA_KEY: nested_state},
        root,
    )

    assert child["content"] == "api only"
    assert child["fingerprint"] == nested_state["project_agent_instructions_fingerprint"]
    assert child["_active_snapshots"] == [nested]
    assert child["index"] == [{"member_id": "workspace-a"}]


def test_unrelated_index_revision_does_not_rotate_active_scope_fingerprint() -> None:
    first = _snapshot()
    second = {**first, "index_revision": "index:changed", "index": ({"other": "sibling"},)}
    assert project_instruction_bundle_fingerprint([first]) == project_instruction_bundle_fingerprint([second])


def test_persistent_shell_scope_tracks_execute_write_and_kill() -> None:
    state = _state(_snapshot())
    created = update_project_instruction_shell_scopes(
        state,
        [
            (
                ToolMessage(content="", tool_call_id="create"),
                {
                    "tool_name": "terminal",
                    "tool_input": {
                        "action": "execute",
                        "mode": "persistent",
                        "working_directory": "api:/services",
                        "command": "bash",
                    },
                    "output": "[persistent terminal created] shell_id=shell-1 status=running",
                    "success": True,
                },
            )
        ],
    )
    assert created == {"shell-1": "api:/services"}

    state["project_instruction_shell_working_directories"] = created
    moved = update_project_instruction_shell_scopes(
        state,
        [
            (
                ToolMessage(content="", tool_call_id="write"),
                {
                    "tool_name": "terminal",
                    "tool_input": {
                        "action": "write",
                        "shell_id": "shell-1",
                        "input": "cd api",
                    },
                    "output": "written",
                    "success": True,
                },
            )
        ],
    )
    assert moved == {"shell-1": "api:/services/api"}

    state["project_instruction_shell_working_directories"] = moved
    removed = update_project_instruction_shell_scopes(
        state,
        [
            (
                ToolMessage(content="", tool_call_id="kill"),
                {
                    "tool_name": "terminal",
                    "tool_input": {"action": "kill", "shell_id": "shell-1"},
                    "output": "killed",
                    "success": True,
                },
            )
        ],
    )
    assert removed == {}


@pytest.mark.asyncio
async def test_unknown_persistent_shell_scope_is_fail_closed() -> None:
    call = {
        "id": "write",
        "name": "terminal",
        "args": {"action": "write", "shell_id": "old-shell", "input": "yes"},
    }
    result = await preflight_project_instructions([call], _state(_snapshot()))
    assert PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED in result.rejected[0][0].content
    assert "可信 cwd 未绑定" in result.rejected[0][0].content


@pytest.mark.asyncio
async def test_concurrent_threads_keep_scoped_refresh_isolated(monkeypatch) -> None:
    async def fake_load(thread_id: str, **kwargs):
        return _snapshot(
            member_id=f"workspace-{thread_id}",
            target_path=str(kwargs.get("tool_path") or ""),
            rule_path="src/AGENTS.md",
            content=f"rules for {thread_id}",
        )

    monkeypatch.setattr(
        "app.agent.services.project_instruction_preflight.load_project_instructions",
        fake_load,
    )

    async def run(thread_id: str):
        token = current_thread_id.set(thread_id)
        try:
            return await preflight_project_instructions(
                [
                    {
                        "id": thread_id,
                        "name": "text_file",
                        "args": {"action": "modify", "path": "src/main.py"},
                    }
                ],
                _state(_snapshot(member_id=f"workspace-{thread_id}")),
            )
        finally:
            current_thread_id.reset(token)

    first, second = await asyncio.gather(run("one"), run("two"))
    assert first.state_update["project_agent_instructions"] == "rules for one"
    assert second.state_update["project_agent_instructions"] == "rules for two"
