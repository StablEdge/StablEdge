"""生图产物落点：项目对话 → 项目根、全局对话 → 全局项目目录，拿不到工作目录时退回对话私有 out/。"""

from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

from app.agent.prompts.scope_hint import current_scope_snapshot
from app.runtime.context import current_thread_id
from app.tools import creative_image_output as module
from app.tools.creative_image_constants import CONVERSATION_OUT_DIR, GENERATED_IMAGES_DIR

_THREAD_ID = "thread"
_TASK_ID = "task"
_FILENAME = "creative-image-task-1.png"
# 宿主 canonicalize 出来的路径在 Windows 上带扩展长度前缀，落点与返回值都必须剥掉。
_HOST_PREFIX = "\\\\?\\" if sys.platform == "win32" else ""


class _Proxy:
    """宿主文件网关替身：按给定根解析相对路径，记录每次 classify 与写入。"""

    resolve_root: Path | None = None
    decision = "allow"
    classified: list[str] = []
    writes: list[str] = []

    async def path_classify(self, path: str, thread_id: str | None = None) -> dict[str, object]:
        assert thread_id == _THREAD_ID
        type(self).classified.append(path)
        root = type(self).resolve_root
        assert root is not None, "未配置解析根时不该向宿主 classify"
        return {"decision": type(self).decision, "resolved_path": _HOST_PREFIX + str(root / path)}

    async def file_write_bytes(self, path: str, _data: bytes, *, thread_id: str | None) -> dict[str, object] | None:
        assert thread_id == _THREAD_ID
        type(self).writes.append(path)
        if CONVERSATION_OUT_DIR in Path(path).parts and Path(path).is_absolute():
            return {"stored_path": f"{thread_id}/{CONVERSATION_OUT_DIR}/{Path(path).name}"}
        return None


async def _fake_download(_url: str) -> tuple[bytes, str]:
    return b"image", "png"


@pytest.fixture(autouse=True)
def _host(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    _Proxy.resolve_root = None
    _Proxy.decision = "allow"
    _Proxy.classified = []
    _Proxy.writes = []
    monkeypatch.setattr(module.config, "conversations_dir", str(tmp_path / "conversations"))
    monkeypatch.setattr(module, "_proxy", _Proxy)
    monkeypatch.setattr(module, "_download_image", _fake_download)
    token = current_thread_id.set(_THREAD_ID)
    yield
    current_thread_id.reset(token)


async def _save(scope: dict[str, object]) -> list[str]:
    token = current_scope_snapshot.set(scope)
    try:
        return await module.save_results(_TASK_ID, ["https://oss.example/1.png"])
    finally:
        current_scope_snapshot.reset(token)


def _private_out(tmp_path: Path) -> str:
    return str(tmp_path / "conversations" / _THREAD_ID / CONVERSATION_OUT_DIR / _FILENAME)


@pytest.mark.asyncio
async def test_project_chat_saves_into_project_generated_images(tmp_path: Path) -> None:
    project = tmp_path / "project"
    _Proxy.resolve_root = project

    paths = await _save({"workspace_kind": "local", "default_cwd": str(project)})

    expected = str(project / GENERATED_IMAGES_DIR / _FILENAME)
    assert _Proxy.classified == [f"{GENERATED_IMAGES_DIR}/{_FILENAME}"]
    assert _Proxy.writes == [expected]
    assert paths == [expected]


@pytest.mark.asyncio
async def test_global_chat_saves_into_projects_home_generated_images(tmp_path: Path) -> None:
    projects_home = tmp_path / "Projects"
    _Proxy.resolve_root = projects_home

    paths = await _save(
        {"workspace_kind": "local", "default_cwd": str(projects_home), "active_workspace": ""},
    )

    expected = str(projects_home / GENERATED_IMAGES_DIR / _FILENAME)
    assert _Proxy.writes == [expected]
    assert paths == [expected]


@pytest.mark.asyncio
async def test_session_worktree_chat_saves_into_worktree_project(tmp_path: Path) -> None:
    worktree = tmp_path / "worktrees" / "abc" / "repo"
    _Proxy.resolve_root = worktree

    paths = await _save(
        {
            "workspace_kind": "local",
            "default_cwd": str(worktree),
            "worktree": {"branch": "b", "project_root": str(worktree), "origin_root": str(tmp_path / "repo")},
        },
    )

    assert paths == [str(worktree / GENERATED_IMAGES_DIR / _FILENAME)]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("scope", "resolve_dir", "decision", "expect_classify"),
    [
        # 全局目录没配置、也没有活动项目：宿主下发的 default_cwd 为空，不向宿主要落点。
        ({"workspace_kind": "local", "default_cwd": ""}, None, "allow", False),
        # SSH 对话：工作目录在远端，本机图片工具读不到。
        ({"workspace_kind": "ssh", "default_cwd": "/srv/app"}, None, "allow", False),
        # 宿主把相对路径解析到工作目录以外（如联调组第一项是 SSH 成员时落到 Projects home 默认值）。
        ({"workspace_kind": "composite", "default_cwd": "MEMBER"}, "elsewhere", "allow", True),
        # 宿主未放行。
        ({"workspace_kind": "local", "default_cwd": "MEMBER"}, "MEMBER", "ask", True),
    ],
)
async def test_falls_back_to_conversation_out_without_usable_workspace(
    tmp_path: Path,
    scope: dict[str, object],
    resolve_dir: str | None,
    decision: str,
    expect_classify: bool,
) -> None:
    member = tmp_path / "member"
    scope = {key: (str(member) if value == "MEMBER" else value) for key, value in scope.items()}
    if resolve_dir is not None:
        _Proxy.resolve_root = member if resolve_dir == "MEMBER" else tmp_path / resolve_dir
    _Proxy.decision = decision

    paths = await _save(scope)

    assert _Proxy.classified == ([f"{GENERATED_IMAGES_DIR}/{_FILENAME}"] if expect_classify else [])
    assert _Proxy.writes == [_private_out(tmp_path)]
    assert paths == [_private_out(tmp_path)]


@pytest.mark.asyncio
async def test_relative_fallback_without_conversations_dir_resolves_to_absolute(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    host_cwd = tmp_path / "host-cwd"
    _Proxy.resolve_root = host_cwd
    monkeypatch.setattr(module.config, "conversations_dir", "")

    paths = await _save({})

    assert _Proxy.writes == [f"{CONVERSATION_OUT_DIR}/{_FILENAME}"]
    assert paths == [str(host_cwd / CONVERSATION_OUT_DIR / _FILENAME)]
