"""creative_image 的超时与失败文案：网关 PROVIDER_TIMEOUT、其他失败原样、桌面端轮询超时、超时取值。"""

from __future__ import annotations

import pytest

from app.tools import creative_image as module
from app.tools import creative_image_constants as constants
from app.tools import creative_image_http as http_module
from app.tools.creative_image_testing import capabilities as _capabilities
from app.tools.creative_image_testing import catalog as _catalog
from app.tools.creative_image_testing import detail as _detail


async def _run_with_terminal_task(
    monkeypatch: pytest.MonkeyPatch,
    task: dict[str, object],
) -> tuple[str, list[tuple[str, str]], list[str]]:
    calls: list[tuple[str, str]] = []
    polls: list[str] = []

    async def fake_request(method: str, path: str, **_kwargs: object) -> dict[str, object]:
        calls.append((method, path))
        if path == "/capabilities":
            return _capabilities()
        if path == "/capabilities/Seedream%205.0%20Lite":
            return _detail()
        if path == "/models":
            return _catalog()
        if path == "/generations":
            return {"task_id": "task-1", "status": "queued"}
        raise AssertionError(path)

    async def fake_upload(_paths: list[str]) -> list[str]:
        return []

    async def fake_poll(task_id: str) -> dict[str, object]:
        polls.append(task_id)
        return {"task_id": task_id, **task}

    async def unexpected_save(*_args: object) -> list[str]:
        raise AssertionError("failed task must not save results")

    monkeypatch.setattr(module, "_dab_request", fake_request)
    monkeypatch.setattr(module, "_upload_references", fake_upload)
    monkeypatch.setattr(module, "_poll_task", fake_poll)
    monkeypatch.setattr(module, "_save_results", unexpected_save)

    result = await module.creative_image.coroutine(
        prompt="draw an island",
        action_name="生成海岛图片",
        model="Seedream 5.0 Lite",
    )
    return result, calls, polls


@pytest.mark.asyncio
async def test_provider_timeout_returns_unified_message_without_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    result, calls, polls = await _run_with_terminal_task(
        monkeypatch,
        {
            "status": "failed",
            "error_code": constants.PROVIDER_TIMEOUT,
            "error_message": "upstream timed out after 900s",
            "http_status_code": 504,
        },
    )

    assert result == f"Error: 生图失败: {constants.IMAGE_TIMEOUT_ERROR}"
    assert constants.IMAGE_TIMEOUT_ERROR == (
        f"{constants.PROVIDER_TIMEOUT_MESSAGE}{constants.PROVIDER_TIMEOUT_NO_RETRY_HINT}"
    )
    assert "图片生成超时，请稍后重试" in result
    assert "不要自动再次调用" in result or "勿自动再次调用" in result
    assert constants.CREATIVE_IMAGE_TOOL_NAME in result
    assert "生图任务失败" not in result
    assert "upstream timed out" not in result
    assert result.count("生图失败") == 1
    assert [call for call in calls if call[0] == "POST"] == [("POST", "/generations")]
    assert polls == ["task-1"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("task", "expected"),
    [
        (
            {"status": "failed", "error_code": "CONTENT_BLOCKED", "error_message": "内容不合规"},
            "Error: 生图失败: 生图任务失败: 内容不合规",
        ),
        (
            {"status": "failed", "error_code": "PROVIDER_ERROR"},
            "Error: 生图失败: 生图任务失败: PROVIDER_ERROR",
        ),
        ({"status": "canceled"}, "Error: 生图失败: 生图任务失败: canceled"),
    ],
)
async def test_other_failed_tasks_keep_original_message(
    monkeypatch: pytest.MonkeyPatch,
    task: dict[str, object],
    expected: str,
) -> None:
    result, calls, _polls = await _run_with_terminal_task(monkeypatch, task)

    assert result == expected
    assert constants.PROVIDER_TIMEOUT_NO_RETRY_HINT not in result
    assert [call for call in calls if call[0] == "POST"] == [("POST", "/generations")]


@pytest.mark.asyncio
async def test_local_poll_timeout_cancels_and_returns_unified_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, str]] = []

    async def fake_request(method: str, path: str, **_kwargs: object) -> dict[str, object]:
        calls.append((method, path))
        if path == "/capabilities":
            return _capabilities()
        if path == "/capabilities/Seedream%205.0%20Lite":
            return _detail()
        if path == "/models":
            return _catalog()
        if path == "/generations":
            return {"task_id": "task-1", "status": "queued"}
        if path == "/tasks/task-1":
            return {"task_id": "task-1", "status": "running"}
        if path == "/tasks/task-1/cancel":
            return {}
        raise AssertionError(path)

    async def fake_upload(_paths: list[str]) -> list[str]:
        return []

    async def no_sleep(_delay: float) -> None:
        return None

    # 工具入口与真实的 _poll_task 各自从所在模块取 _dab_request，两处都要打桩；
    # 总超时设为 0，首次轮询未到终态即超时，不真等。
    monkeypatch.setattr(module, "_dab_request", fake_request)
    monkeypatch.setattr(http_module, "_dab_request", fake_request)
    monkeypatch.setattr(http_module, "POLL_TIMEOUT_SECONDS", 0)
    monkeypatch.setattr(http_module.asyncio, "sleep", no_sleep)
    monkeypatch.setattr(module, "_upload_references", fake_upload)

    result = await module.creative_image.coroutine(
        prompt="draw an island",
        action_name="生成海岛图片",
        model="Seedream 5.0 Lite",
    )

    assert result == f"Error: 生图失败: {constants.IMAGE_TIMEOUT_ERROR}"
    assert "图片生成超时，请稍后重试" in result
    assert constants.PROVIDER_TIMEOUT_NO_RETRY_HINT in result
    posts = [call for call in calls if call[0] == "POST"]
    assert posts == [("POST", "/generations"), ("POST", "/tasks/task-1/cancel")]


def test_poll_timeout_covers_gateway_task_lifetime() -> None:
    # 上游单次 ≤900s，worker 层整个任务 ≤1020s（含重试）；客户端轮询总超时必须更长，
    # 才能拿到网关的 PROVIDER_TIMEOUT 终态而不是先行取消。
    assert constants.POLL_TIMEOUT_SECONDS > 1020
    # Me 的组件：模型超时最长 1800 秒，worker 兜底 1860 秒。
    assert constants.POLL_TIMEOUT_SECONDS_ME > 1860
