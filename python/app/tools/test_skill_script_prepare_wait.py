"""Windows 首次铺持久授权：PREPARING 时显示进度并重试同一调用，超过上限才交给模型；取消即停止重试。"""

import asyncio
import functools
import json
from pathlib import Path

import httpx
import pytest

from app.agent.eventbus.names import CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING
from app.api.agent.sse import SSE, sse_frame
from app.api.agent.stream_event_policy import PASSTHROUGH_CUSTOM_EVENTS
from app.runtime.context import current_thread_id, current_tool_call_id
from app.security_proxy.skill_script import SkillScriptExecuteResult
from app.skills.constants import (
    SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE,
    SKILL_SCRIPT_SANDBOX_PREPARING_CODE,
)
from app.tools import skill_script_prepare_wait as wait
from app.tools.skill_tool import create_skill_tool
from app.tools.test_skill_run_script import _registry

_ROUTE = "http://127.0.0.1/secure/skills/script/execute"


def _gateway_error(code: str, status: int, **extra) -> httpx.HTTPStatusError:
    response = httpx.Response(
        status,
        json={"code": code, "message": "x", "retryable": True, **extra},
        request=httpx.Request("POST", _ROUTE),
    )
    return httpx.HTTPStatusError(str(status), request=response.request, response=response)


def _preparing(processed: int) -> httpx.HTTPStatusError:
    return _gateway_error(SKILL_SCRIPT_SANDBOX_PREPARING_CODE, 503, progress=processed)


def _done() -> SkillScriptExecuteResult:
    return SkillScriptExecuteResult(
        status="completed", exit_code=0, stdout="ok", stderr="", duration_ms=1, truncated=False
    )


@pytest.fixture
def events(monkeypatch) -> list[tuple[str, dict]]:
    captured: list[tuple[str, dict]] = []

    async def _emit(name, payload, _config, **_kwargs):
        captured.append((name, payload))

    monkeypatch.setattr(wait, "emit_custom_event", _emit)
    return captured


def test_retries_preparing_with_progress_until_the_grant_is_ready(events) -> None:
    outcomes = [_preparing(1200), _preparing(35000), _done()]

    async def _call():
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    result = asyncio.run(wait.call_until_prepared(_call, retry_delay=0))

    assert result.exit_code == 0
    assert events == [
        (CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING, {"text": "@i18n:status.sandboxPreparing:1200"}),
        (CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING, {"text": "@i18n:status.sandboxPreparing:35000"}),
    ]


def test_interrupted_preparation_is_retried_and_the_status_says_it_is_resuming(events) -> None:
    outcomes = [
        _gateway_error(SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE, 503, progress=800),
        _gateway_error(SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE, 503, progress=1900000),
        _done(),
    ]

    async def _call():
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    result = asyncio.run(wait.call_until_prepared(_call, retry_delay=0))

    assert result.exit_code == 0
    assert events == [
        (CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING, {"text": "@i18n:status.sandboxResuming:800"}),
        (CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING, {"text": "@i18n:status.sandboxResuming:1900000"}),
    ]


def test_gives_up_after_the_total_limit_and_reraises_the_last_preparing(events) -> None:
    now = [0.0]
    calls = []

    async def _call():
        calls.append(now[0])
        now[0] += 10.0
        raise _preparing(len(calls))

    with pytest.raises(httpx.HTTPStatusError) as caught:
        asyncio.run(wait.call_until_prepared(_call, max_wait=25.0, retry_delay=0, clock=lambda: now[0]))

    assert wait.gateway_error_progress(caught.value) == 3
    assert len(calls) == 3
    assert len(events) == 2


def test_other_errors_are_not_retried(events) -> None:
    calls = []

    async def _call():
        calls.append(1)
        raise _gateway_error("SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE", 500)

    with pytest.raises(httpx.HTTPStatusError):
        asyncio.run(wait.call_until_prepared(_call, retry_delay=0))

    assert calls == [1]
    assert events == []


def test_cancelling_the_tool_call_stops_retrying(events) -> None:
    calls = []

    async def _call():
        calls.append(1)
        raise _preparing(5)

    async def _scenario() -> None:
        task = asyncio.create_task(wait.call_until_prepared(_call, retry_delay=3600))
        while not events:
            await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(_scenario())
    assert calls == [1]


@pytest.mark.parametrize("progress", [None, -1, True, "12", 1.5])
def test_malformed_progress_reads_as_zero(progress) -> None:
    extra = {} if progress is None else {"progress": progress}
    assert wait.gateway_error_progress(_gateway_error(SKILL_SCRIPT_SANDBOX_PREPARING_CODE, 503, **extra)) == 0
    assert wait.gateway_error_progress(RuntimeError("no response")) == 0


def test_preparing_event_is_forwarded_as_a_status_frame() -> None:
    event = PASSTHROUGH_CUSTOM_EVENTS[CUSTOM_EVENT_SKILL_SCRIPT_SANDBOX_PREPARING]
    frame = sse_frame(event, text=wait.preparing_status_text(7))
    payload = json.loads(frame.removeprefix("data: ").strip())
    assert event == SSE.STATUS
    assert payload == {"type": SSE.STATUS, "text": "@i18n:status.sandboxPreparing:7"}


def _run_script(monkeypatch, tmp_path: Path, error: httpx.HTTPStatusError) -> str:
    class _Proxy:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def skill_script_execute(self, _request):
            raise error

    monkeypatch.setattr("app.tools.skill_script_action.RustSecurityProxy", _Proxy)
    monkeypatch.setattr(
        "app.tools.skill_script_action.call_until_prepared",
        functools.partial(wait.call_until_prepared, max_wait=0, retry_delay=0),
    )
    thread_token = current_thread_id.set("thread-1")
    call_token = current_tool_call_id.set("call-1")
    try:
        return asyncio.run(
            create_skill_tool(_registry(tmp_path)).ainvoke(
                {
                    "action_name": "运行脚本",
                    "action": "run_script",
                    "skill_name": "standard-skill",
                    "path": "scripts/run.py",
                }
            )
        )
    finally:
        current_thread_id.reset(thread_token)
        current_tool_call_id.reset(call_token)


@pytest.mark.parametrize(
    ("code", "phrase", "status"),
    [
        (SKILL_SCRIPT_SANDBOX_PREPARING_CODE, "准备权限", 503),
        (SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE, "上次为这个项目准备权限时中断了", 503),
        (SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING_CODE, "正在接着准备", 503),
        ("SKILL_SCRIPT_SANDBOX_MASK_INCOMPLETE", "重试无效", 500),
        ("SKILL_SCRIPT_SANDBOX_NETWORK_BUSY", "联网方式不同", 409),
    ],
)
def test_sandbox_codes_reach_the_model_as_hints(monkeypatch, tmp_path: Path, events, code, phrase, status) -> None:
    output = _run_script(monkeypatch, tmp_path, _gateway_error(code, status, progress=1))
    assert output.startswith(f"{code}:")
    assert phrase in output
    assert "HTTPStatusError" not in output
