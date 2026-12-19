"""Linux 上沙箱不可用时接在 `plugin_worker` 错误摘要后面的那段话；别的平台、别的码一字不差。"""

from __future__ import annotations

import json
import sys

import httpx
import pytest

from app.agent.services.plugin_redaction import model_tool_output, sanitize_tool_output
from app.runtime.context import reset_agent_request_context, set_agent_request_context
from app.tools.linux_sandbox_guidance import (
    FIX_IS_NOT_YOURS,
    SEE_STATUS_PAGE,
    WORKER_SANDBOX_UNAVAILABLE_CODE,
    WORKER_SANDBOX_UNAVAILABLE_HINT,
    worker_sandbox_unavailable_hint,
)
from app.tools.plugin_worker_constants import CATEGORY_HOST_ERROR, WORKER_ERROR_MESSAGE_PREFIX
from app.tools.plugin_worker_errors import WorkerErrorSummary, redact_worker_text
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME, _plugin_worker
from app.tools.skill_script_platform_hints import sandbox_unavailable_reason_hint

LINUX = "linux"
# 宿主对这个码回的状态：`src-tauri/src/security/server/routes/plugin_worker.rs` 的 `worker_status`
# 落到最后一支（码里没有它按关键字归类的那几个词）。
HOST_STATUS = 422
SETUP_FAILED = "SANDBOX_SETUP_FAILED"
SPAWN_FAILED = "SANDBOX_SPAWN_FAILED"


def _summary_output(code: str) -> str:
    """加这段话之前模型看到的那一行：只有摘要。"""
    return WorkerErrorSummary(code, CATEGORY_HOST_ERROR, HOST_STATUS, None, "").to_tool_output()


async def _invoke_failing_with(monkeypatch: pytest.MonkeyPatch, code: str) -> str:
    """让宿主对 Worker 调用回给定的码，取 `plugin_worker` 交给模型的输出。"""
    request = httpx.Request("POST", "http://127.0.0.1/secure/plugin/worker/invoke")
    response = httpx.Response(HOST_STATUS, json={"error": code}, request=request)

    async def fake_invoke(self, payload):  # noqa: ARG001
        raise httpx.HTTPStatusError(str(HOST_STATUS), request=request, response=response)

    monkeypatch.setattr("app.tools.plugin_worker_tool.RustSecurityProxy.plugin_worker_invoke", fake_invoke)
    tokens = set_agent_request_context(
        thread_id="thread-1",
        turn_id=None,
        stream_id="stream-1",
        plugin_bindings=[
            {
                "instance_id": "instance-1",
                "plugin_id": "example.ocr-ui",
                "plugin_version": "1.0.0",
                "workspace_id": "main",
                "snapshot_version": 2,
                "skill_name": "plugin.example.ocr-ui",
            }
        ],
    )
    try:
        return await _plugin_worker(worker_id="default", service_id=None, method="ocr.extract")
    finally:
        reset_agent_request_context(tokens)


def test_linux_sandbox_unavailable_says_the_four_things() -> None:
    hint = worker_sandbox_unavailable_hint(LINUX, WORKER_SANDBOX_UNAVAILABLE_CODE)
    assert hint == WORKER_SANDBOX_UNAVAILABLE_HINT
    assert "不是这个插件坏了" in hint
    assert "设置 › 高级与诊断 › 沙箱状态" in hint
    assert "不要自己用终端" in hint
    assert "修好以后再调用即可" in hint
    # 四层意思的先后：是什么问题、到哪看、谁来修、修好以后怎么办。
    positions = [hint.index(part) for part in ("不是这个插件坏了", SEE_STATUS_PAGE, FIX_IS_NOT_YOURS, "修好以后再调用")]
    assert positions == sorted(positions)


def test_page_pointer_and_not_yours_are_the_same_sentences_as_the_skill_script_path() -> None:
    skill_hint = sandbox_unavailable_reason_hint(
        LINUX, "SKILL_SCRIPT_SANDBOX_UNAVAILABLE", {"reason": "SBX_BWRAP_NOT_FOUND"}
    )
    for sentence in (SEE_STATUS_PAGE, FIX_IS_NOT_YOURS):
        assert sentence in skill_hint
        assert sentence in WORKER_SANDBOX_UNAVAILABLE_HINT


@pytest.mark.parametrize("platform", ["win32", "darwin", "cygwin", ""])
def test_other_platforms_add_nothing(platform: str) -> None:
    assert worker_sandbox_unavailable_hint(platform, WORKER_SANDBOX_UNAVAILABLE_CODE) == ""


@pytest.mark.parametrize(
    "code",
    [
        SETUP_FAILED,
        SPAWN_FAILED,
        "SANDBOX_TIMEOUT",
        "SKILL_SCRIPT_SANDBOX_UNAVAILABLE",
        "PLUGIN_WORKER_EXITED",
        "PLUGIN_WORKER_QUARANTINED",
        "PLUGIN_WORKER_INVOKE_FAILED",
        "sandbox_unavailable",
        "",
    ],
)
def test_other_codes_add_nothing_on_linux(code: str) -> None:
    assert worker_sandbox_unavailable_hint(LINUX, code) == ""


def test_no_redaction_step_changes_the_sentence() -> None:
    """摘要那一道（高熵串、路径、手机号）和工具输出那一道（凭据）都不改这段话。"""
    hint = WORKER_SANDBOX_UNAVAILABLE_HINT
    assert redact_worker_text(hint) == hint
    assert sanitize_tool_output(hint) == hint
    full = f"{_summary_output(WORKER_SANDBOX_UNAVAILABLE_CODE)}\n{hint}"
    assert model_tool_output(PLUGIN_WORKER_TOOL_NAME, full) == full


@pytest.mark.asyncio
async def test_tool_appends_the_hint_only_on_linux(monkeypatch: pytest.MonkeyPatch) -> None:
    output = await _invoke_failing_with(monkeypatch, WORKER_SANDBOX_UNAVAILABLE_CODE)
    plain = _summary_output(WORKER_SANDBOX_UNAVAILABLE_CODE)
    if sys.platform.startswith(LINUX):
        assert output == f"{plain}\n{WORKER_SANDBOX_UNAVAILABLE_HINT}"
    else:
        assert output == plain


@pytest.mark.asyncio
@pytest.mark.parametrize("code", [SETUP_FAILED, SPAWN_FAILED, "PLUGIN_WORKER_EXITED"])
async def test_tool_output_for_other_codes_is_unchanged_everywhere(monkeypatch: pytest.MonkeyPatch, code: str) -> None:
    output = await _invoke_failing_with(monkeypatch, code)
    assert output == _summary_output(code)
    assert json.loads(output[len(WORKER_ERROR_MESSAGE_PREFIX) :])["code"] == code
