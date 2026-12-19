from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app import host_platform
from app.agent.services.unattended_policy import current_unattended
from app.tools import ask_user_tool, secret_env_listing, secret_env_tool, shell_tool
from app.tools.generated_secret_env_contract import SECRET_ENV_GROUP_MAX


class _FakeProxy:
    def __init__(self, entries: list[dict[str, Any]]) -> None:
        self.entries = entries
        self.shell_calls: list[dict[str, Any]] = []

    async def secret_env_list(self) -> list[dict[str, Any]]:
        return self.entries

    async def shell_execute(self, command: str, timeout: int, **kwargs: Any) -> dict[str, Any]:
        self.shell_calls.append({"command": command, **kwargs})
        return {"mode": "oneshot", "stdout": "ok", "stderr": "", "exit_code": 0}


@pytest.fixture
def events(monkeypatch) -> list[dict]:
    captured: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    return captured


def _use_proxy(monkeypatch, entries: list[dict[str, Any]]) -> _FakeProxy:
    proxy = _FakeProxy(entries)
    monkeypatch.setattr(secret_env_tool, "_proxy", lambda: proxy)
    monkeypatch.setattr(shell_tool, "_proxy", lambda: proxy)
    return proxy


def _answer(question_id: str, selected: list[str], free_text: str = "") -> str:
    return json.dumps({"answers": [{"question_id": question_id, "selected": selected, "free_text": free_text}]})


@pytest.mark.asyncio
async def test_list_shows_names_and_availability_without_values(monkeypatch) -> None:
    _use_proxy(
        monkeypatch,
        [
            {"name": "OPENAI_API_KEY", "description": "模型调用", "group": None, "available": True},
            {"name": "OSS_ID", "description": "", "group": "OSS_ID + OSS_SECRET", "available": False},
        ],
    )
    result = await secret_env_tool.secret_env.coroutine(action="list")
    assert "OPENAI_API_KEY：可用" in result
    assert "OSS_ID：不可用" in result
    assert "组：OSS_ID + OSS_SECRET" in result


@pytest.mark.asyncio
async def test_request_pair_shows_card_and_accepts_only_the_saved_marker(monkeypatch, events) -> None:
    # 本机怎么引用密钥按宿主平台给；这里锁 Windows 那一句，Linux 的在 app/test_linux_wording.py。
    monkeypatch.setattr(host_platform, "current_platform", lambda: "win32")
    _use_proxy(monkeypatch, [{"name": "OSS_SECRET", "available": True}])
    task = asyncio.create_task(
        secret_env_tool.secret_env.coroutine(action="request", names=["OSS_ID", "OSS_SECRET"], description="上传到 OSS")
    )
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    question = events[0]["questions"][0]
    assert question["input_kind"] == "secret_env"
    assert question["names"] == ["OSS_ID", "OSS_SECRET"]
    assert question["existing"] == ["OSS_SECRET"]
    batch_id = events[0]["question_id"]

    assert not ask_user_tool.submit_answer(batch_id, _answer("secret_env", [], "sk-leaked"))
    assert not task.done()
    assert ask_user_tool.submit_answer(batch_id, _answer("secret_env", ["secret_env_saved"]))
    result = await task
    assert "用户已保存 OSS_ID, OSS_SECRET" in result
    assert "secret_env=['OSS_ID', 'OSS_SECRET']" in result
    assert (
        "...)，命令里用 $env:OSS_ID、$env:OSS_SECRET（PowerShell）或 %NAME%（CMD）引用；"
        "SSH 远端用 $NAME（sh）或 $env:NAME（Windows PowerShell），每台主机第一次使用需用户确认；不要把值打印出来。"
    ) in result
    assert "sk-leaked" not in result


@pytest.mark.asyncio
async def test_list_states_it_only_covers_the_current_scope(monkeypatch) -> None:
    _use_proxy(monkeypatch, [])
    assert secret_env_listing.SCOPE_NOTE in await secret_env_tool.secret_env.coroutine(action="list")
    _use_proxy(monkeypatch, [{"name": "API_KEY", "available": True}])
    assert secret_env_listing.SCOPE_NOTE in await secret_env_tool.secret_env.coroutine(action="list")


@pytest.mark.asyncio
async def test_request_for_all_available_names_skips_the_card(monkeypatch, events) -> None:
    _use_proxy(
        monkeypatch,
        [
            {"name": "OSS_ID", "available": True, "value": "sk-must-not-leak"},
            {"name": "OSS_SECRET", "available": True},
        ],
    )
    result = await secret_env_tool.secret_env.coroutine(
        action="request", names=["OSS_ID", "OSS_SECRET"], description="上传到 OSS"
    )
    assert events == []
    payload = json.loads(result)
    assert payload["status"] == secret_env_tool.REQUEST_STATUS_ALREADY_AVAILABLE
    assert payload["existing"] == ["OSS_ID", "OSS_SECRET"]
    assert payload["card_shown"] is False
    assert "secret_env=['OSS_ID', 'OSS_SECRET']" in payload["message"]
    assert "sk-must-not-leak" not in result
    assert "value" not in payload


@pytest.mark.asyncio
async def test_request_with_overwrite_still_shows_the_card(monkeypatch, events) -> None:
    _use_proxy(monkeypatch, [{"name": "API_KEY", "available": True}])
    task = asyncio.create_task(
        secret_env_tool.secret_env.coroutine(
            action="request", names=["API_KEY"], description="换新密钥", overwrite=True
        )
    )
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    question = events[0]["questions"][0]
    assert question["input_kind"] == "secret_env"
    assert question["existing"] == ["API_KEY"]
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env", ["secret_env_saved"]))
    result = await task
    assert "用户已保存 API_KEY" in result
    assert "已存在：API_KEY" in result


@pytest.mark.asyncio
async def test_request_with_unavailable_existing_name_still_shows_the_card(monkeypatch, events) -> None:
    _use_proxy(monkeypatch, [{"name": "API_KEY", "available": False}])
    task = asyncio.create_task(
        secret_env_tool.secret_env.coroutine(action="request", names=["API_KEY"], description="模型调用")
    )
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert events[0]["questions"][0]["existing"] == ["API_KEY"]
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env", ["secret_env_declined"]))
    assert "已存在：API_KEY" in await task


@pytest.mark.asyncio
async def test_request_partially_existing_marks_existing_names_in_result(monkeypatch, events) -> None:
    _use_proxy(monkeypatch, [{"name": "OSS_SECRET", "available": True}])
    task = asyncio.create_task(
        secret_env_tool.secret_env.coroutine(action="request", names=["OSS_ID", "OSS_SECRET"], description="上传到 OSS")
    )
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert len(events) == 1
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env", ["secret_env_saved"]))
    result = await task
    assert "其中已存在：OSS_SECRET" in result
    assert "OSS_ID" not in result.split("其中已存在：", 1)[1].split("）", 1)[0]


@pytest.mark.asyncio
async def test_request_validates_names_and_description(monkeypatch, events) -> None:
    _use_proxy(monkeypatch, [])
    run = secret_env_tool.secret_env.coroutine
    assert "不合法" in await run(action="request", names=["lower_case"], description="x")
    over_limit = [f"KEY_{index}" for index in range(secret_env_tool.SECRET_ENV_REQUEST_MAX + 1)]
    assert f"1~{SECRET_ENV_GROUP_MAX}" in await run(action="request", names=over_limit, description="x")
    assert "description" in await run(action="request", names=["API_KEY"])
    assert events == []


@pytest.mark.asyncio
async def test_request_accepts_up_to_the_limit_in_one_card(monkeypatch, events) -> None:
    assert secret_env_tool.SECRET_ENV_REQUEST_MAX == SECRET_ENV_GROUP_MAX
    _use_proxy(monkeypatch, [])
    names = ["SERVER_HOST", "SERVER_USER", "SERVER_PASSWORD", "SERVER_PORT"]
    task = asyncio.create_task(
        secret_env_tool.secret_env.coroutine(action="request", names=names, description="登录服务器")
    )
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert len(events) == 1
    assert events[0]["questions"][0]["names"] == names
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env", ["secret_env_saved"]))
    assert "用户已保存 SERVER_HOST, SERVER_USER, SERVER_PASSWORD, SERVER_PORT" in await task


@pytest.mark.asyncio
async def test_delete_requires_existing_names_and_confirmation(monkeypatch, events) -> None:
    _use_proxy(monkeypatch, [{"name": "API_KEY", "available": True}])
    run = secret_env_tool.secret_env.coroutine
    assert "不存在" in await run(action="delete", names=["OTHER"])

    task = asyncio.create_task(run(action="delete", names=["API_KEY"]))
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert events[0]["questions"][0]["input_kind"] == "secret_env_delete"
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env_delete", ["secret_env_declined"]))
    assert "拒绝删除" in await task


@pytest.mark.asyncio
async def test_unattended_mode_short_circuits_request_and_delete(monkeypatch, events) -> None:
    _use_proxy(monkeypatch, [{"name": "API_KEY", "available": True}])
    token = current_unattended.set(True)
    try:
        run = secret_env_tool.secret_env.coroutine
        assert await run(action="request", names=["NEW_KEY"], description="x") == secret_env_tool.UNATTENDED_DECLINED
        # 已存在且可用时无需用户参与，无人值守下也直接告知可用。
        assert secret_env_tool.REQUEST_STATUS_ALREADY_AVAILABLE in await run(
            action="request", names=["API_KEY"], description="x"
        )
        assert await run(action="delete", names=["API_KEY"]) == secret_env_tool.UNATTENDED_DECLINED
        assert "API_KEY" in await run(action="list")
    finally:
        current_unattended.reset(token)
    assert events == []


@pytest.mark.asyncio
async def test_terminal_execute_forwards_secret_env_names(monkeypatch) -> None:
    proxy = _use_proxy(monkeypatch, [])
    result = await shell_tool.terminal._arun(
        action="execute",
        command="python upload.py",
        action_name="上传",
        timeout=60,
        mode="oneshot",
        shell="",
        working_directory="",
        secret_env=["OSS_ID", "OSS_SECRET"],
    )
    assert "[exit_code: 0]" in result
    assert proxy.shell_calls[0]["secret_env"] == ["OSS_ID", "OSS_SECRET"]
