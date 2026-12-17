"""密钥环境变量用于 SSH 远端 oneshot：主机授权卡、重试一次、错误码透传、工具说明（0.4.5 §二十三）。"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from app.agent.services.unattended_policy import current_unattended
from app.tools import ask_user_tool, secret_env_remote, secret_env_tool, shell_schema, shell_tool

_HOST_ERROR = (
    "400 Bad Request for url 'http://127.0.0.1/secure/shell/execute': "
    '{"success":false,"error":{"type":"Validation","message":"SECRET_ENV_REMOTE_HOST_NOT_GRANTED: '
    '第一次把密钥送到这台主机前需要用户确认；profile_id=p-1 host=deploy@10.0.0.5:22 names=API_KEY"}}'
)
_NOT_ALLOWED_ERROR = "Validation error: SECRET_ENV_REMOTE_NOT_ALLOWED: OTHER 不能送往 deploy@10.0.0.5:22"
_SHELL_ERROR = "Validation error: SECRET_ENV_REMOTE_SHELL_UNSUPPORTED: 识别不出 deploy@10.0.0.5:22 的 shell"


class _RemoteProxy:
    def __init__(self, *, granted: bool = False, error: str = _HOST_ERROR) -> None:
        self.granted = granted
        self.error = error
        self.shell_calls: list[dict[str, Any]] = []

    async def shell_execute(self, command: str, timeout: int, **kwargs: Any) -> dict[str, Any]:
        self.shell_calls.append({"command": command, **kwargs})
        if not self.granted:
            raise RuntimeError(self.error)
        return {"mode": "oneshot", "stdout": "***API_KEY***", "stderr": "", "exit_code": 0}


@pytest.fixture
def events(monkeypatch) -> list[dict]:
    captured: list[dict] = []

    async def capture_event(_name: str, payload: dict, **_kwargs) -> None:
        captured.append(payload)

    monkeypatch.setattr(ask_user_tool, "dispatch", capture_event)
    return captured


def _use(monkeypatch, proxy: _RemoteProxy) -> _RemoteProxy:
    monkeypatch.setattr(shell_tool, "_proxy", lambda: proxy)
    return proxy


def _answer(selected: list[str]) -> str:
    kind = secret_env_remote.INPUT_KIND_SECRET_ENV_REMOTE_GRANT
    return json.dumps({"answers": [{"question_id": kind, "selected": selected, "free_text": ""}]})


async def _execute() -> str:
    return await shell_tool.terminal._arun(
        action="execute",
        command='curl -H "Authorization: Bearer $API_KEY" https://example.com',
        action_name="远端调用",
        timeout=60,
        mode="oneshot",
        shell="",
        working_directory="server:/",
        secret_env=["API_KEY"],
    )


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


def test_parse_target_reads_profile_and_host() -> None:
    assert secret_env_remote.parse_target(_HOST_ERROR) == ("p-1", "deploy@10.0.0.5:22")
    assert secret_env_remote.parse_target("SECRET_ENV_REMOTE_HOST_NOT_GRANTED: profile_id=p-1") is None


@pytest.mark.asyncio
async def test_first_use_asks_host_grant_then_retries_once(monkeypatch, events) -> None:
    proxy = _use(monkeypatch, _RemoteProxy())
    task = asyncio.create_task(_execute())
    await _settle()
    question = events[0]["questions"][0]
    assert question["input_kind"] == "secret_env_remote_grant"
    assert question["names"] == ["API_KEY"]
    assert question["profile_id"] == "p-1"
    assert question["host"] == "deploy@10.0.0.5:22"
    # 只接受确认标记：自由文本（可能误填的密钥）不算作答。
    free_text = json.dumps(
        {"answers": [{"question_id": "secret_env_remote_grant", "selected": [], "free_text": "sk-123"}]}
    )
    assert not ask_user_tool.submit_answer(events[0]["question_id"], free_text)
    proxy.granted = True
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer(["secret_env_granted"]))
    result = await task
    assert "[exit_code: 0]" in result
    assert len(proxy.shell_calls) == 2
    assert all(call["secret_env"] == ["API_KEY"] for call in proxy.shell_calls)


@pytest.mark.asyncio
async def test_declined_host_grant_does_not_run(monkeypatch, events) -> None:
    proxy = _use(monkeypatch, _RemoteProxy())
    task = asyncio.create_task(_execute())
    await _settle()
    assert ask_user_tool.submit_answer(events[0]["question_id"], _answer(["secret_env_declined"]))
    result = await task
    assert "用户拒绝" in result and "deploy@10.0.0.5:22" in result
    assert len(proxy.shell_calls) == 1


@pytest.mark.asyncio
async def test_unattended_host_grant_is_skipped(monkeypatch, events) -> None:
    proxy = _use(monkeypatch, _RemoteProxy())
    token = current_unattended.set(True)
    try:
        result = await _execute()
    finally:
        current_unattended.reset(token)
    assert secret_env_remote.HOST_NOT_GRANTED in result
    assert events == []
    assert len(proxy.shell_calls) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("error", [_NOT_ALLOWED_ERROR, _SHELL_ERROR])
async def test_allowlist_and_shell_errors_pass_through(monkeypatch, events, error: str) -> None:
    proxy = _use(monkeypatch, _RemoteProxy(error=error))
    result = await _execute()
    code = error.split(": ")[1]
    assert result.startswith("[error]") and code in result
    assert events == []
    assert len(proxy.shell_calls) == 1


@pytest.mark.asyncio
async def test_unparsed_host_error_does_not_ask(events) -> None:
    async def call() -> dict[str, Any]:
        raise RuntimeError("SECRET_ENV_REMOTE_HOST_NOT_GRANTED: 需要确认")

    result = await secret_env_tool.run_with_token_grant(call, ["API_KEY"])
    assert isinstance(result, str) and "无法请用户授权" in result
    assert events == []


def test_descriptions_mention_remote_oneshot() -> None:
    doc = secret_env_tool.secret_env.description
    assert "SSH remote" in doc and "not persistent" in doc
    assert "SECRET_ENV_REMOTE_NOT_ALLOWED" in doc
    field = shell_schema.TerminalExecuteInput.model_fields["secret_env"].description or ""
    assert "SSH remote oneshot" in field
    assert "SSH 远端 oneshot" in (shell_tool._shell_execute.__doc__ or "")
