"""scope_hint 单测：per-thread 缓存隔离与联调组（composite）文案。"""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from app.agent.prompts import scope_hint
from app.runtime.context import current_thread_id


@pytest.fixture(autouse=True)
def _clear_cache():
    scope_hint._scope_cache.clear()
    yield
    scope_hint._scope_cache.clear()


COMPOSITE_SCOPE = {
    "scope": "restricted",
    "workspace_kind": "composite",
    "workspace_name": "支付联调",
    "default_cwd": "D:\\proj\\frontend",
    "workspace_paths": [],
    "allowed_paths": ["D:\\proj\\frontend", "D:\\proj\\backend"],
    "workspace_members": [
        {
            "name": "frontend",
            "path": "D:\\proj\\frontend",
            "kind": "local",
            "os": "windows",
            "path_style": "backslash",
            "shell": "powershell",
            "role_description": "Web 前端",
        },
        {
            "name": "backend",
            "path": "D:\\proj\\backend",
            "kind": "local",
            "os": "windows",
            "path_style": "backslash",
            "shell": "powershell",
            "role_description": "订单微服务",
        },
        {
            "name": "linux-api",
            "path": "/srv/api",
            "kind": "ssh",
            "os": "linux",
            "path_style": "slash",
            "shell": "bash",
            "role_description": "远端 API 服务",
        },
    ],
}


@pytest.mark.asyncio
async def test_cache_is_isolated_per_thread():
    """并行对话的 scope 缓存互不串台（D6 回归）。"""
    fetch = AsyncMock(side_effect=lambda tid: {"default_cwd": f"root-of-{tid}"})
    with patch.object(scope_hint, "_fetch_scope", fetch):
        token = current_thread_id.set("thread-a")
        try:
            info_a = await scope_hint.get_cached_scope()
        finally:
            current_thread_id.reset(token)
        token = current_thread_id.set("thread-b")
        try:
            info_b = await scope_hint.get_cached_scope()
            # 命中缓存：同 thread 第二次不再 fetch。
            info_b2 = await scope_hint.get_cached_scope()
        finally:
            current_thread_id.reset(token)

    assert info_a["default_cwd"] == "root-of-thread-a"
    assert info_b["default_cwd"] == "root-of-thread-b"
    assert info_b2 is info_b
    assert fetch.await_count == 2


@pytest.mark.asyncio
async def test_composite_hint_lists_members_and_protocol():
    """composite scope 输出平级成员、职责与跨根别名协议。"""
    with patch.object(scope_hint, "get_cached_scope", AsyncMock(return_value=COMPOSITE_SCOPE)):
        hint = await scope_hint.get_scope_hint()

    assert "支付联调" in hint
    assert "frontend" in hint and "backend" in hint
    assert "Members are equal peers" in hint
    assert "main project" not in hint
    assert "Web 前端" in hint and "订单微服务" in hint
    assert "linux-api" in hint and "Linux(SSH)" in hint and "bash" in hint
    # 跨根寻址协议与产物落盘纪律。
    assert "member:/relative/path" in hint
    assert "do not write outside the member projects" in hint
    # 成员环境元数据（OS / shell / 路径风格）。
    assert "Windows" in hint and "PowerShell" in hint
    assert "working_directory" in hint


@pytest.mark.asyncio
async def test_fetch_failure_returns_empty_hint():
    with patch.object(scope_hint, "_fetch_scope", AsyncMock(return_value={})):
        assert await scope_hint.get_scope_hint() == ""


@pytest.mark.asyncio
async def test_snapshot_is_normalized_and_frozen_for_whole_tool_loop():
    first = {
        **COMPOSITE_SCOPE,
        "allowed_paths": ["D:/proj/backend/", "D:\\proj\\frontend"],
        "workspace_members": list(reversed(COMPOSITE_SCOPE["workspace_members"])),
    }
    second = {**COMPOSITE_SCOPE, "default_cwd": "D:\\other"}
    fetch = AsyncMock(side_effect=[first, second])
    token = current_thread_id.set("thread-frozen")
    try:
        with patch.object(scope_hint, "_fetch_scope", fetch):
            snapshot, first_fp, changed = await scope_hint.create_scope_snapshot()
            snapshot_token = scope_hint.current_scope_snapshot.set(snapshot)
            try:
                scope_hint._scope_cache.clear()  # 模拟 TTL 到期，冻结值仍不得切换。
                assert await scope_hint.get_cached_scope() == snapshot
                assert (await scope_hint.get_cached_scope())["default_cwd"] == "D:\\proj\\frontend"
            finally:
                scope_hint.current_scope_snapshot.reset(snapshot_token)
            scope_hint._scope_cache.clear()
            next_snapshot, next_fp, next_changed = await scope_hint.create_scope_snapshot(first_fp)
    finally:
        current_thread_id.reset(token)

    assert changed is False
    assert [member["name"] for member in snapshot["workspace_members"]] == [
        "backend",
        "frontend",
        "linux-api",
    ]
    assert first_fp != next_fp
    assert next_changed is True
    assert next_snapshot["default_cwd"] == "D:\\other"


def test_normalization_keeps_fingerprint_stable_across_order_and_slashes():
    left = scope_hint.normalize_scope(
        {
            "allowed_paths": ["D:/b/", "D:\\a"],
            "workspace_members": [{"name": "b", "path": "D:/b/"}, {"name": "a", "path": "D:\\a"}],
        }
    )
    right = scope_hint.normalize_scope(
        {
            "allowed_paths": ["D:\\a", "D:\\b"],
            "workspace_members": [{"name": "a", "path": "D:\\a"}, {"name": "b", "path": "D:\\b"}],
        }
    )
    assert scope_hint.scope_fingerprint(left) == scope_hint.scope_fingerprint(right)


def test_normalization_drops_unknown_transient_fields():
    base = scope_hint.normalize_scope(
        {
            "scope": "restricted",
            "default_cwd": "D:\\proj",
            "request_timestamp": "2026-08-13T17:00:00Z",
            "workspace_members": [
                {"name": "app", "path": "D:\\proj", "heartbeat_ms": 123},
            ],
        }
    )
    changed_transients = scope_hint.normalize_scope(
        {
            "scope": "restricted",
            "default_cwd": "D:\\proj",
            "request_timestamp": "2026-08-13T17:01:00Z",
            "workspace_members": [
                {"name": "app", "path": "D:\\proj", "heartbeat_ms": 456},
            ],
        }
    )
    assert base == changed_transients
    assert "request_timestamp" not in base
    assert "heartbeat_ms" not in base["workspace_members"][0]


@pytest.mark.asyncio
async def test_previous_scope_fingerprint_survives_process_restart_semantics():
    first = scope_hint.normalize_scope({"scope": "restricted", "default_cwd": "D:\\old"})
    previous = scope_hint.scope_fingerprint(first)
    with patch.object(
        scope_hint,
        "_get_cached_scope",
        AsyncMock(return_value=scope_hint.normalize_scope({"scope": "restricted", "default_cwd": "D:\\new"})),
    ):
        _, current, changed = await scope_hint.create_scope_snapshot(previous)

    assert current != previous
    assert changed is True


def test_normalization_keeps_runtime_fields_read_by_runtime_hint():
    info = scope_hint.normalize_scope({"default_cwd": "D:\\proj", "default_shell": "power_shell", "remote_os": "Linux"})
    assert info["default_shell"] == "power_shell"
    assert info["remote_os"] == "Linux"


def test_normalization_strips_windows_extended_path_prefix():
    info = scope_hint.normalize_scope(
        {
            "default_cwd": "\\\\?\\D:\\新建",
            "workspace_paths": ["\\\\?\\D:\\新建\\"],
            "allowed_paths": ["\\\\?\\UNC\\server\\share\\dir"],
        }
    )
    assert info["default_cwd"] == "D:\\新建"
    assert info["workspace_paths"] == ["D:\\新建"]
    assert info["allowed_paths"] == ["\\\\server\\share\\dir"]


WORKTREE = {
    "branch": "stabledge/fork-1",
    "base": "0123456789abcdef",
    "origin_root": "D:/proj/",
    "project_root": "D:\\wt\\fork-1\\proj",
}


def test_worktree_is_normalized_and_changes_fingerprint():
    plain = scope_hint.normalize_scope({"scope": "full", "default_cwd": "D:\\proj"})
    inside = scope_hint.normalize_scope({"scope": "full", "default_cwd": "D:\\proj", "worktree": WORKTREE})
    assert inside["worktree"]["origin_root"] == "D:\\proj"
    assert scope_hint.scope_fingerprint(plain) != scope_hint.scope_fingerprint(inside)
    # Host 没有工作树时不带该字段；空值同样视为不在工作树里。
    assert "worktree" not in scope_hint.normalize_scope({"scope": "full", "worktree": None})
    assert "worktree" not in scope_hint.normalize_scope({"scope": "full", "worktree": {"branch": ""}})


def test_worktree_sentence_sits_inside_scope_hint():
    info = scope_hint.normalize_scope({"scope": "full", "default_cwd": "D:\\proj", "worktree": WORKTREE})
    hint = scope_hint.scope_hint_text(info)
    assert hint.count("[") == 1 and hint.endswith("]")
    assert "branch `stabledge/fork-1` (cut from `01234567`)" in hint
    assert "worktree directory `D:\\wt\\fork-1\\proj`" in hint
    assert "original project `D:\\proj`" in hint
    # 终端日志写回原项目，提示里给出原项目下的日志目录。
    assert (
        f"{scope_hint.WORKTREE_TERMINAL_LOG_LEAD}the original project's `D:\\proj\\.stabledge\\.cache\\terminal_log\\`"
        in hint
    )
    assert hint.count("[") == 1 and hint.endswith("]")
    left = scope_hint.scope_hint_text(scope_hint.normalize_scope({"scope": "full", "default_cwd": "D:\\proj"}))
    assert "worktree" not in left


@pytest.mark.parametrize(
    "extra",
    [
        {"scope": "restricted", "allowed_paths": ["D:\\proj"]},
        {"workspace_kind": scope_hint.WORKSPACE_KIND_COMPOSITE},
    ],
    ids=["restricted", "composite"],
)
def test_worktree_sentence_joins_restricted_and_composite_hints(extra: dict):
    base = {**COMPOSITE_SCOPE, **extra} if "workspace_kind" in extra else {"default_cwd": "D:\\proj", **extra}
    plain = scope_hint.scope_hint_text(scope_hint.normalize_scope(base))
    inside = scope_hint.scope_hint_text(scope_hint.normalize_scope({**base, "worktree": WORKTREE}))
    assert scope_hint.WORKTREE_SENTENCE_LEAD not in plain
    assert inside.count(scope_hint.WORKTREE_SENTENCE_LEAD) == 1 and inside.endswith("]")
    # 工作树说明接在同一对方括号内，原有范围文字原样保留。
    assert inside.startswith(plain[:-1])


@pytest.mark.asyncio
async def test_turn_snapshot_bypasses_ttl_but_survives_fetch_failure():
    token = current_thread_id.set("thread-fresh")
    fetch = AsyncMock(side_effect=[{"scope": "full", "worktree": WORKTREE}, {"scope": "full"}, {}])
    try:
        with patch.object(scope_hint, "_fetch_scope", fetch):
            entered, _, _ = await scope_hint.create_scope_snapshot()
            left, _, _ = await scope_hint.create_scope_snapshot()
            failed, _, _ = await scope_hint.create_scope_snapshot()
    finally:
        current_thread_id.reset(token)
        scope_hint._scope_cache.clear()
    assert "worktree" in entered
    assert "worktree" not in left
    assert failed == left


@pytest.mark.asyncio
async def test_cold_start_failure_is_not_cached_and_keeps_the_previous_fingerprint():
    token = current_thread_id.set("thread-cold")
    fetch = AsyncMock(side_effect=[{}, {"scope": "full"}])
    try:
        with patch.object(scope_hint, "_fetch_scope", fetch):
            failed, failed_fp, failed_changed = await scope_hint.create_scope_snapshot("sha256:prev")
            assert "thread-cold" not in scope_hint._scope_cache
            recovered, _, _ = await scope_hint.create_scope_snapshot("sha256:prev")
    finally:
        current_thread_id.reset(token)
    assert failed == {}
    assert (failed_fp, failed_changed) == ("sha256:prev", False)
    assert recovered == {"scope": "full"}


@pytest.mark.asyncio
async def test_hint_omits_empty_workspace_clause():
    scope = {"scope": "full", "default_cwd": "D:\\proj", "workspace_paths": []}
    with patch.object(scope_hint, "get_cached_scope", AsyncMock(return_value=scope)):
        hint = await scope_hint.get_scope_hint()

    assert "User workspace" not in hint
    assert "Default working directory: D:\\proj. " in hint
