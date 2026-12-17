"""密钥变量命名组（Q-84）的 sidecar 侧：分组列表、request 的 group 预检与卡片字段、录入后的分组提示、
terminal 的 secret_group 透传、主机授权卡列出组成员。"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.tools import ask_user_tool, secret_env_listing, secret_env_tool, shell_tool
from app.tools.generated_secret_env_contract import SECRET_ENV_GROUP_MAX, SECRET_ENV_GROUP_NAME_MAX_CHARS

_HOST_ERROR = (
    "Validation error: SECRET_ENV_REMOTE_HOST_NOT_GRANTED: 第一次把密钥送到这台主机前需要用户确认；"
    "profile_id=p-1 host=deploy@10.0.0.5:22"
)


def _entry(name: str, group: str | None = None, **extra: Any) -> dict[str, Any]:
    return {"name": name, "available": True, "group": group, "groupId": f"g-{group}" if group else None, **extra}


class _Proxy:
    def __init__(self, entries: list[dict[str, Any]], *, error: str = "") -> None:
        self.entries = entries
        self.error = error
        self.shell_calls: list[dict[str, Any]] = []

    async def secret_env_list(self) -> list[dict[str, Any]]:
        return self.entries

    async def shell_execute(self, command: str, timeout: int, **kwargs: Any) -> dict[str, Any]:
        self.shell_calls.append({"command": command, **kwargs})
        if self.error:
            raise RuntimeError(self.error)
        return {"mode": "oneshot", "stdout": "ok", "stderr": "", "exit_code": 0}


@pytest.fixture
def events(monkeypatch) -> list[dict]:
    captured: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    return captured


def _use(monkeypatch, proxy: _Proxy) -> _Proxy:
    monkeypatch.setattr(secret_env_tool, "_proxy", lambda: proxy)
    monkeypatch.setattr(shell_tool, "_proxy", lambda: proxy)
    return proxy


def _answer(kind: str, selected: list[str]) -> str:
    return json.dumps({"answers": [{"question_id": kind, "selected": selected, "free_text": ""}]})


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


def _request(**kwargs: Any):
    return secret_env_tool.secret_env.coroutine(action="request", description="登录服务器", **kwargs)


@pytest.mark.asyncio
async def test_list_groups_members_and_shows_secret_group_usage(monkeypatch) -> None:
    _use(monkeypatch, _Proxy([_entry("DB_HOST", "数据库"), _entry("API_KEY"), _entry("DB_PASS", "数据库")]))
    result = await secret_env_tool.secret_env.coroutine(action="list")
    lines = result.splitlines()
    header = lines.index(f"组「数据库」（2/{SECRET_ENV_GROUP_MAX}，整组注入用 secret_group=['数据库']）：")
    assert lines[header + 1].startswith("- DB_HOST：可用") and "组：数据库" in lines[header + 1]
    assert lines[header + 2].startswith("- DB_PASS：可用")
    assert lines[header + 3] == "未分组："
    assert lines[header + 4].startswith("- API_KEY：可用")


@pytest.mark.asyncio
async def test_list_without_groups_has_no_ungrouped_header(monkeypatch) -> None:
    _use(monkeypatch, _Proxy([_entry("API_KEY")]))
    assert "未分组" not in await secret_env_tool.secret_env.coroutine(action="list")


@pytest.mark.asyncio
async def test_request_into_a_full_group_returns_full_without_a_card(monkeypatch, events) -> None:
    members = [_entry(f"SRV_{index}", "Server") for index in range(SECRET_ENV_GROUP_MAX)]
    _use(monkeypatch, _Proxy(members))
    result = await _request(names=["SRV_NEW"], group="server")
    assert result.startswith(secret_env_listing.SECRET_ENV_GROUP_FULL)
    assert "「Server」" in result and f"上限 {SECRET_ENV_GROUP_MAX}" in result
    assert events == []


@pytest.mark.asyncio
async def test_request_refilling_existing_members_does_not_count_twice(monkeypatch, events) -> None:
    members = [_entry(f"SRV_{index}", "Server", available=False) for index in range(SECRET_ENV_GROUP_MAX)]
    _use(monkeypatch, _Proxy(members))
    task = asyncio.create_task(_request(names=["SRV_0", "SRV_1"], group="Server"))
    await _settle()
    assert events and events[0]["questions"][0]["group"] == "Server"
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env", ["secret_env_declined"]))
    assert "用户拒绝录入" in await task


@pytest.mark.asyncio
@pytest.mark.parametrize("group", ["x" * (SECRET_ENV_GROUP_NAME_MAX_CHARS + 1), "坏\n组名"])
async def test_request_with_invalid_group_name_is_refused(monkeypatch, events, group: str) -> None:
    _use(monkeypatch, _Proxy([]))
    result = await _request(names=["SRV_HOST"], group=group)
    assert result.startswith(secret_env_listing.SECRET_ENV_GROUP_NAME_INVALID)
    assert events == []


@pytest.mark.asyncio
async def test_tokens_do_not_join_groups(monkeypatch, events) -> None:
    _use(monkeypatch, _Proxy([]))
    assert "不参与分组" in await _request(names=["GH_TOKEN"], group="代码托管")
    assert events == []


@pytest.mark.asyncio
async def test_card_carries_the_suggested_group_and_result_reports_the_saved_group(monkeypatch, events) -> None:
    proxy = _use(monkeypatch, _Proxy([]))
    names = ["SRV_HOST", "SRV_USER"]
    task = asyncio.create_task(_request(names=names, group="  生产服务器 "))
    await _settle()
    question = events[0]["questions"][0]
    assert question["group"] == "生产服务器" and question["names"] == names
    # 用户在卡片上把组名改成了「prod」：结果以宿主实际写入的组为准。
    proxy.entries = [_entry("SRV_HOST", "prod"), _entry("SRV_USER", "prod")]
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env", ["secret_env_saved"]))
    result = await task
    assert "用户已保存 SRV_HOST, SRV_USER" in result
    assert "组「prod」" in result and "secret_group=['prod']" in result


@pytest.mark.asyncio
async def test_request_without_group_sends_an_empty_group(monkeypatch, events) -> None:
    _use(monkeypatch, _Proxy([]))
    task = asyncio.create_task(_request(names=["API_KEY"]))
    await _settle()
    assert events[0]["questions"][0]["group"] == ""
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer("secret_env", ["secret_env_saved"]))
    assert "secret_group" not in await task


def test_description_states_the_shared_limit() -> None:
    doc = secret_env_tool.secret_env.description
    assert f"1-{SECRET_ENV_GROUP_MAX} variables" in doc
    assert f"at most {SECRET_ENV_GROUP_MAX} variables" in doc
    assert f"at most {SECRET_ENV_GROUP_NAME_MAX_CHARS} characters" in doc
    assert "secret_group" in doc


@pytest.mark.asyncio
async def test_terminal_forwards_secret_group(monkeypatch) -> None:
    proxy = _use(monkeypatch, _Proxy([]))
    result = await shell_tool.terminal._arun(
        action="execute", command="deploy.sh", action_name="部署", secret_group=["生产服务器"]
    )
    assert "[exit_code: 0]" in result
    assert proxy.shell_calls[0]["secret_group"] == ["生产服务器"]
    assert "secret_env" not in proxy.shell_calls[0]


@pytest.mark.asyncio
async def test_host_grant_card_lists_group_members(monkeypatch, events) -> None:
    entries = [_entry("SRV_HOST", "prod"), _entry("SRV_PASS", "prod"), _entry("OTHER", "misc")]
    proxy = _use(monkeypatch, _Proxy(entries, error=_HOST_ERROR))
    task = asyncio.create_task(
        shell_tool.terminal._arun(
            action="execute",
            command="ssh-deploy",
            action_name="远端部署",
            working_directory="server:/",
            secret_env=["API_KEY"],
            secret_group=["PROD"],
        )
    )
    await _settle()
    assert events[0]["questions"][0]["names"] == ["API_KEY", "SRV_HOST", "SRV_PASS"]
    proxy.error = ""
    assert ask_user_tool.submit_answer(
        events[0]["question_id"], _answer("secret_env_remote_grant", ["secret_env_granted"])
    )
    assert "[exit_code: 0]" in await task
    assert all(call["secret_group"] == ["PROD"] for call in proxy.shell_calls)


def test_expand_names_ignores_unknown_groups() -> None:
    entries = [_entry("A", "one"), _entry("B", "one")]
    assert secret_env_listing.expand_names(entries, ["B"], ["ONE", "missing"]) == ["B", "A"]
    assert secret_env_listing.expand_names(entries, ["B"], None) == ["B"]
