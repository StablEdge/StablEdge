"""代码托管令牌（GH_TOKEN / GITLAB_TOKEN）与 secret_env 打通：列表展示、首次注入授权卡（方案 §13.3）。"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.agent.services.unattended_policy import current_unattended
from app.runtime.context import fs_scope_override, fs_scope_thread_id
from app.tools import ask_user_tool, secret_env_tool, shell_tool

_GRANT_ERROR = "Validation error: CICD_TOKEN_GRANT_REQUIRED: 本对话第一次向命令注入代码托管令牌"
_GRANT_THREAD = "thread-grant-test"


class _GrantProxy:
    def __init__(self, entries: list[dict[str, Any]] | None = None, *, granted: bool = False) -> None:
        self.entries = entries or []
        self.granted = granted
        self.shell_calls: list[dict[str, Any]] = []

    async def secret_env_list(self) -> list[dict[str, Any]]:
        return self.entries

    async def shell_execute(self, command: str, timeout: int, **kwargs: Any) -> dict[str, Any]:
        self.shell_calls.append({"command": command, **kwargs})
        if not self.granted:
            raise RuntimeError(_GRANT_ERROR)
        return {"mode": "oneshot", "stdout": "ok", "stderr": "", "exit_code": 0}


@pytest.fixture
def events(monkeypatch) -> list[dict]:
    captured: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    return captured


def _use(monkeypatch, proxy: _GrantProxy) -> _GrantProxy:
    monkeypatch.setattr(secret_env_tool, "_proxy", lambda: proxy)
    monkeypatch.setattr(shell_tool, "_proxy", lambda: proxy)
    return proxy


def _answer(selected: list[str]) -> str:
    return json.dumps({"answers": [{"question_id": "secret_env_token_grant", "selected": selected, "free_text": ""}]})


async def _execute() -> str:
    return await shell_tool.terminal._arun(
        action="execute",
        command="gh run list",
        action_name="查看运行",
        timeout=60,
        mode="oneshot",
        shell="",
        working_directory="",
        secret_env=["GH_TOKEN"],
    )


@pytest.mark.asyncio
async def test_list_shows_token_entries_as_forge_accounts(monkeypatch) -> None:
    _use(
        monkeypatch,
        _GrantProxy(
            [
                {"name": "GH_TOKEN", "description": "me@github.com", "available": True, "source": "forge"},
                {"name": "GITLAB_TOKEN", "description": "", "available": False, "source": "forge"},
            ]
        ),
    )
    result = await secret_env_tool.secret_env.coroutine(action="list")
    assert "GH_TOKEN：可用（代码托管账号 me@github.com" in result
    assert "GITLAB_TOKEN：未连接代码托管账号" in result


@pytest.mark.asyncio
async def test_first_injection_asks_grant_then_retries_once(monkeypatch, events) -> None:
    proxy = _use(monkeypatch, _GrantProxy())
    # create_task 在创建时复制上下文，作用域须在它之前设好。
    with fs_scope_override(_GRANT_THREAD):
        task = asyncio.create_task(_execute())
    for _ in range(5):
        await asyncio.sleep(0)
    question = events[0]["questions"][0]
    assert question["input_kind"] == "secret_env_token_grant"
    assert question["names"] == ["GH_TOKEN"]
    assert question["thread_id"] == _GRANT_THREAD
    # 只接受确认标记，自由文本不算作答。
    assert not ask_user_tool.submit_answer(events[0]["question_id"], json.dumps({"answers": []}))
    proxy.granted = True
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer(["secret_env_granted"]))
    result = await task
    assert "[exit_code: 0]" in result
    assert len(proxy.shell_calls) == 2


@pytest.mark.asyncio
async def test_grant_card_omits_thread_without_scope(monkeypatch, events) -> None:
    """Q315 后续：没有对话作用域时，授权卡里不放 thread_id 键。"""
    assert not fs_scope_thread_id()
    proxy = _use(monkeypatch, _GrantProxy())
    task = asyncio.create_task(_execute())
    for _ in range(5):
        await asyncio.sleep(0)
    question = events[0]["questions"][0]
    assert question["input_kind"] == "secret_env_token_grant"
    assert "thread_id" not in question
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer(["secret_env_declined"]))
    assert "用户拒绝" in await task
    assert len(proxy.shell_calls) == 1


@pytest.mark.asyncio
async def test_declined_grant_does_not_run(monkeypatch, events) -> None:
    proxy = _use(monkeypatch, _GrantProxy())
    task = asyncio.create_task(_execute())
    for _ in range(5):
        await asyncio.sleep(0)
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer(["secret_env_declined"]))
    assert "用户拒绝" in await task
    assert len(proxy.shell_calls) == 1


@pytest.mark.asyncio
async def test_unattended_grant_is_skipped(monkeypatch, events) -> None:
    _use(monkeypatch, _GrantProxy())
    token = current_unattended.set(True)
    try:
        result = await _execute()
    finally:
        current_unattended.reset(token)
    assert "CICD_TOKEN_GRANT_REQUIRED" in result
    assert events == []


@pytest.mark.asyncio
async def test_account_required_does_not_ask_grant(events) -> None:
    """V3-6：宿主先校验账号，没连账号返回 FORGE_ACCOUNT_REQUIRED 时不弹授权卡、不重试。"""
    calls: list[int] = []

    async def no_account() -> dict[str, Any]:
        calls.append(1)
        raise RuntimeError("Validation error: FORGE_ACCOUNT_REQUIRED: GH_TOKEN 不可用：还没有连接 GitHub 账号")

    with pytest.raises(RuntimeError, match="FORGE_ACCOUNT_REQUIRED"):
        await secret_env_tool.run_with_token_grant(no_account, ["GH_TOKEN"])
    assert events == []
    assert calls == [1]


@pytest.mark.asyncio
async def test_other_errors_are_not_swallowed() -> None:
    async def boom() -> dict[str, Any]:
        raise RuntimeError("SECRET_ENV_UNAVAILABLE: X")

    with pytest.raises(RuntimeError):
        await secret_env_tool.run_with_token_grant(boom, ["X"])
