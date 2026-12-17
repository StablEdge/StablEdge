"""Q400：外部任务会话永久不能安装 CLI。宿主 preview 回专用码时不弹卡、不缓存票据，回执带「不要重试」。"""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock, patch

from app.cli.errors import LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED, LOCAL_CLI_INSTALL_TOKEN_EXPIRED
from app.cli.install_constants import ROUTE_CLI_INSTALL_APPROVAL, ROUTE_CLI_INSTALL_COMMIT, ROUTE_CLI_INSTALL_PREVIEW
from app.cli.install_gateway import CliInstallGateway, set_install_gateway_for_tests
from app.issues_gate.gate_thread import GATE_THREAD_ID_FIELD
from app.runtime.context import current_fs_scope
from app.tools import cli_install
from app.tools.cli_install import preview_cache, run_commit, run_preview

THREAD = "t-external"
DENIED = {
    "status": "error",
    "error_code": LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED,
    "message": "installing CLI tools is not allowed in external task sessions",
}


class _Host:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        self.calls.append((route, payload))
        if route == ROUTE_CLI_INSTALL_PREVIEW:
            return DENIED
        raise AssertionError(f"denied preview must not reach {route}")


def _run(host: _Host, ask: AsyncMock) -> tuple[str, str]:
    preview_cache.clear()
    set_install_gateway_for_tests(CliInstallGateway(post=host.post))
    scope = current_fs_scope.set("wt-external")
    try:
        with patch.object(cli_install, "ask_install_approval", ask):
            preview = asyncio.run(run_preview(THREAD, "tsc", "npm", "typescript", None))
            commit = asyncio.run(
                run_commit(
                    thread_id=THREAD,
                    preview_token="tok-any",
                    metadata={"tool_call_id": "c1"},
                    config={},
                    timeout_seconds=30.0,
                )
            )
    finally:
        current_fs_scope.reset(scope)
        set_install_gateway_for_tests(None)
        preview_cache.clear()
    return preview, commit


def test_external_preview_is_denied_without_card() -> None:
    host = _Host()
    ask = AsyncMock()
    preview, commit = _run(host, ask)
    ask.assert_not_called()
    ask.assert_not_awaited()
    assert preview.startswith(f"Error: {LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED}: ")
    assert "不要重试" in preview
    assert "(retryable=false)" in preview
    assert "命令行工具" in preview
    # 被拒的 preview 不缓存票据：后续 commit 也不登记审批、不弹卡。
    assert commit.startswith(f"Error: {LOCAL_CLI_INSTALL_TOKEN_EXPIRED}: ")
    routes = [route for route, _ in host.calls]
    assert routes == [ROUTE_CLI_INSTALL_PREVIEW]
    assert ROUTE_CLI_INSTALL_APPROVAL not in routes and ROUTE_CLI_INSTALL_COMMIT not in routes


def test_preview_body_carries_gate_thread_id() -> None:
    host = _Host()
    _run(host, AsyncMock())
    body = host.calls[0][1]
    assert body["thread_id"] == THREAD
    assert body[GATE_THREAD_ID_FIELD] == "wt-external"
