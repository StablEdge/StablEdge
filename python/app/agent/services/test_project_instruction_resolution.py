from __future__ import annotations

import httpx
import pytest

from app.agent.nodes.tool_node import make_tool_node
from app.agent.services import project_instruction_resolution as resolution
from app.agent.services.project_instruction_preflight import (
    PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED,
    PROJECT_INSTRUCTIONS_REFRESH_REQUIRED,
    _shell_scope_targets,
    preflight_project_instructions,
    update_project_instruction_shell_scopes,
)
from app.agent.services.test_project_instruction_preflight import _snapshot, _state
from app.primitives.messages import AIMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id

_LOADER = "app.agent.services.project_instruction_preflight.load_project_instructions"


def _invalid_target(path: str) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://localhost/secure/project-instructions/read")
    response = httpx.Response(
        400,
        json={"error": {"type": "Validation", "message": f"PROJECT_INSTRUCTIONS_TARGET_INVALID: {path}"}},
        request=request,
    )
    return httpx.HTTPStatusError("err", request=request, response=response)


def _status_error(status: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://localhost/secure/project-instructions/read")
    response = httpx.Response(status, text="secret-body", request=request)
    return httpx.HTTPStatusError("err", request=request, response=response)


class _ScriptedLoader:
    """按顺序抛出脚本里的异常，脚本用完后返回快照。"""

    def __init__(self, failures: list[Exception]) -> None:
        self.failures = failures
        self.calls = 0

    async def __call__(self, _thread_id: str, **_kwargs):
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        return _snapshot()


@pytest.fixture
def no_backoff(monkeypatch) -> list[float]:
    slept: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        slept.append(seconds)

    monkeypatch.setattr(resolution.asyncio, "sleep", fake_sleep)
    return slept


_TARGET = resolution.PathTarget("main.py", False)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure",
    [
        httpx.ReadTimeout("slow"),
        httpx.ConnectTimeout("slow"),
        httpx.ConnectError("refused"),
        _status_error(503),
    ],
)
async def test_transient_failure_is_retried_until_success(no_backoff, failure) -> None:
    loader = _ScriptedLoader([failure])
    snapshot = await resolution._load_with_retry(loader, "thread-a", _TARGET)
    assert snapshot == _snapshot()
    assert loader.calls == 2
    assert no_backoff == [resolution.PROJECT_INSTRUCTIONS_RESOLVE_BACKOFF_SECONDS[0]]


@pytest.mark.asyncio
async def test_persistent_timeout_fails_closed_after_max_attempts(no_backoff) -> None:
    attempts = resolution.PROJECT_INSTRUCTIONS_RESOLVE_MAX_ATTEMPTS
    loader = _ScriptedLoader([httpx.ReadTimeout("slow") for _ in range(attempts + 1)])
    with pytest.raises(httpx.ReadTimeout):
        await resolution._load_with_retry(loader, "thread-a", _TARGET)
    assert loader.calls == attempts
    assert len(no_backoff) == attempts - 1


@pytest.mark.asyncio
async def test_client_error_is_not_retried(no_backoff) -> None:
    loader = _ScriptedLoader([_status_error(400), _status_error(400)])
    with pytest.raises(httpx.HTTPStatusError):
        await resolution._load_with_retry(loader, "thread-a", _TARGET)
    assert loader.calls == 1
    assert no_backoff == []


@pytest.mark.asyncio
async def test_timeout_failure_detail_and_log_omit_response_body(monkeypatch, caplog) -> None:
    attempts = resolution.PROJECT_INSTRUCTIONS_RESOLVE_MAX_ATTEMPTS
    failures: list[Exception] = [_status_error(503) for _ in range(attempts - 1)]
    failures.append(httpx.ReadTimeout("slow"))
    loader = _ScriptedLoader(failures)

    async def fake_sleep(_seconds: float) -> None:
        return None

    monkeypatch.setattr(resolution.asyncio, "sleep", fake_sleep)
    with caplog.at_level("INFO", logger=resolution.logger.name):
        result = await resolution.resolve_targets(loader, "thread-a", (_TARGET,))
    assert result.snapshots == {}
    assert "ReadTimeout" in result.failures[0]
    assert "secret-body" not in caplog.text


def _shell_paths(command: str, working_directory: str = ".") -> list[str]:
    call = {
        "name": "terminal",
        "args": {"action": "execute", "command": command, "working_directory": working_directory},
    }
    return [target.path for target in _shell_scope_targets(call, {})]


def test_shell_directories_follow_the_cd_chain() -> None:
    assert _shell_paths(r"cd D:\repo\app; git -C ..\lib log") == ["D:/repo/app", "D:/repo/lib"]
    assert _shell_paths("cd services; git -C api status; cd web") == ["services", "services/api", "services/web"]
    assert _shell_paths("git -C api status", working_directory="ws:/services") == ["ws:/services/api"]


def test_shell_directories_outside_workspace_or_runtime_expanded_are_skipped() -> None:
    assert _shell_paths(r"git -C ..\sibling log") == []
    assert _shell_paths("cd ..; cd repo") == []
    assert _shell_paths("git -C ../other status", working_directory="ws:/") == []
    assert _shell_paths("cd $env:TEMP; git -C sub status; cd D:/repo") == ["D:/repo"]
    assert _shell_paths("cd ~; cd -") == []
    assert _shell_paths("cd D:relative; git -C sub status") == []


def test_set_location_literal_path_keeps_the_cd_chain() -> None:
    command = 'Set-Location -LiteralPath "app"; git -C lib status'
    assert _shell_paths(command, working_directory="repo") == ["repo/app", "repo/app/lib"]


def test_persistent_shell_cwd_ignores_git_dash_c() -> None:
    def created(command: str) -> dict:
        return {
            "tool_name": "terminal",
            "success": True,
            "tool_input": {"action": "execute", "command": command, "working_directory": "repo"},
            "output": "[persistent terminal created] shell_id=shell-1 status=running",
        }

    scopes = update_project_instruction_shell_scopes({}, [(None, created("cd app; git -C ../lib status"))])
    assert scopes == {"shell-1": "repo/app"}
    scopes = update_project_instruction_shell_scopes({}, [(None, created("cd $env:TEMP"))])
    assert scopes == {"shell-1": "repo"}


@pytest.mark.asyncio
async def test_failed_target_rejects_only_its_own_call(monkeypatch) -> None:
    root = _snapshot()

    async def fake_load(_thread_id: str, *, tool_path: str, **_kwargs):
        if tool_path == "bad":
            raise _invalid_target(tool_path)
        return root

    monkeypatch.setattr(_LOADER, fake_load)
    token = current_thread_id.set("thread-a")
    try:
        calls = [
            {"id": "ok", "name": "text_file", "args": {"action": "read", "path": "main.py"}},
            {"id": "bad", "name": "text_file", "args": {"action": "read", "path": "bad"}},
            {"id": "web", "name": "web_search", "args": {"query": "x"}},
        ]
        result = await preflight_project_instructions(calls, _state(root))
        assert not result.refresh_required
        assert [item["tool_call_id"] for _, item in result.rejected] == ["bad"]
        content = result.rejected[0][0].content
        assert PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED in content
        assert "`bad`" in content and "target_invalid" in content
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_unbound_shell_write_rejects_only_itself(monkeypatch) -> None:
    root = _snapshot()

    async def fake_load(_thread_id: str, **_kwargs):
        return root

    monkeypatch.setattr(_LOADER, fake_load)
    token = current_thread_id.set("thread-a")
    try:
        calls = [
            {"id": "write", "name": "terminal", "args": {"action": "write", "shell_id": "gone", "input": "y"}},
            {"id": "read", "name": "text_file", "args": {"action": "read", "path": "main.py"}},
        ]
        result = await preflight_project_instructions(calls, _state(root))
        assert [item["tool_call_id"] for _, item in result.rejected] == ["write"]
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_too_many_targets_still_rejects_the_whole_batch(monkeypatch) -> None:
    root = _snapshot()
    monkeypatch.setattr("app.agent.services.project_instruction_preflight.PROJECT_INSTRUCTIONS_MAX_TARGETS", 1)
    token = current_thread_id.set("thread-a")
    try:
        calls = [
            {"id": "a", "name": "text_file", "args": {"action": "read", "path": "a.py"}},
            {"id": "b", "name": "text_file", "args": {"action": "read", "path": "b.py"}},
        ]
        result = await preflight_project_instructions(calls, _state(root))
        assert [item["tool_call_id"] for _, item in result.rejected] == ["a", "b"]
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_refresh_keeps_specific_failure_for_the_failed_call(monkeypatch) -> None:
    root = _snapshot()
    nested = _snapshot(target_path="api/main.py", rule_path="api/AGENTS.md", content="api only")

    async def fake_load(_thread_id: str, *, tool_path: str, **_kwargs):
        if tool_path == "bad":
            raise _invalid_target(tool_path)
        return nested

    monkeypatch.setattr(_LOADER, fake_load)
    token = current_thread_id.set("thread-a")
    try:
        calls = [
            {"id": "bad", "name": "text_file", "args": {"action": "read", "path": "bad"}},
            {"id": "api", "name": "text_file", "args": {"action": "modify", "path": "api/main.py"}},
            {"id": "web", "name": "web_search", "args": {"query": "x"}},
        ]
        result = await preflight_project_instructions(calls, _state(root))
        assert result.refresh_required
        codes = [(item["tool_call_id"], item["error_code"]) for _, item in result.rejected]
        # 不受新规则管辖的调用（web_search）照常执行，不再陪着整批作废（#22）。
        assert codes == [
            ("bad", PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED),
            ("api", PROJECT_INSTRUCTIONS_REFRESH_REQUIRED),
        ]
        # 规则挂在按调用顺序排第一的拦截结果上，即使它是解析失败的调用。
        assert "api only" in result.rejected[0][0].content
        assert "api only" not in result.rejected[1][0].content
    finally:
        current_thread_id.reset(token)


@pytest.mark.asyncio
async def test_tool_node_executes_calls_that_passed_preflight(monkeypatch) -> None:
    root = _snapshot()
    invoked: list[str] = []

    async def fake_load(_thread_id: str, *, tool_path: str, **_kwargs):
        if tool_path == "bad":
            raise _invalid_target(tool_path)
        return root

    async def run_tool(action: str, path: str) -> str:
        invoked.append(path)
        return f"{action}:{path}"

    monkeypatch.setattr(_LOADER, fake_load)
    tool = StructuredTool.from_function(coroutine=run_tool, name="text_file", description="test")
    calls = [
        {"id": "bad", "name": "text_file", "args": {"action": "read", "path": "bad"}},
        {"id": "ok", "name": "text_file", "args": {"action": "read", "path": "main.py"}},
    ]
    token = current_thread_id.set("thread-a")
    try:
        node = make_tool_node([tool])
        result = await node(
            {**_state(root), "messages": [AIMessage(content="", tool_calls=calls)], "tool_results": []},
            {"metadata": {}},
        )
    finally:
        current_thread_id.reset(token)

    assert invoked == ["main.py"]
    # 结果顺序跟调用顺序一致，与前端按 tool_calls 重建的历史对齐。
    assert [message.tool_call_id for message in result["messages"]] == ["bad", "ok"]
    contents = {message.tool_call_id: str(message.content) for message in result["messages"]}
    assert contents["ok"] == "read:main.py"
    assert contents["bad"].startswith(PROJECT_INSTRUCTIONS_PREFLIGHT_FAILED)
