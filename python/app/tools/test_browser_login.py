"""browser login 选号（Q-80）：username 透传、needs_account_choice 把 candidates 交给模型。"""

from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.ipc.generated_constants import (
    BROWSER_LOGIN_STATUS_NEEDS_ACCOUNT_CHOICE,
    BROWSER_LOGIN_STATUS_NEEDS_CREDENTIALS,
)
from app.security_proxy import RustSecurityProxy
from app.tools.browser_tool import browser


def test_status_constants_match_host_values() -> None:
    assert BROWSER_LOGIN_STATUS_NEEDS_CREDENTIALS == "needs_credentials"
    assert BROWSER_LOGIN_STATUS_NEEDS_ACCOUNT_CHOICE == "needs_account_choice"


@pytest.mark.asyncio
async def test_login_forwards_username() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_login = AsyncMock(
            return_value={"status": "filled", "message": "已用账号 alice 填写 example.com 的登录表单（未提交）"}
        )
        result = await browser.ainvoke(
            {"action": "login", "domain": "example.com", "username": " alice ", "submit": False}
        )

    proxy_factory.return_value.browser_tool_login.assert_awaited_once_with(
        thread_id="default", domain="example.com", submit=False, username="alice"
    )
    assert result.startswith("已用账号 alice")


@pytest.mark.asyncio
async def test_login_without_username_does_not_send_it() -> None:
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_login = AsyncMock(return_value={"status": "submitted"})
        await browser.ainvoke({"action": "login", "domain": "example.com", "tab_id": "T2"})

    proxy_factory.return_value.browser_tool_login.assert_awaited_once_with(
        thread_id="default", domain="example.com", submit=True, tab_id="T2"
    )


@pytest.mark.asyncio
async def test_account_choice_passes_candidates_to_the_model() -> None:
    host = {
        "status": BROWSER_LOGIN_STATUS_NEEDS_ACCOUNT_CHOICE,
        "message": "保管箱中有 example.com 的 2 个 agent 账号（bob、alice）",
        "candidates": ["bob", "alice"],
    }
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_login = AsyncMock(return_value=host)
        result = await browser.ainvoke({"action": "login", "domain": "example.com"})

    assert 'candidates: ["bob", "alice"]' in result
    assert "username" in result
    assert "ask_user" in result
    assert "credential" not in result


@pytest.mark.asyncio
async def test_missing_named_account_keeps_the_host_message_and_asks_for_credentials() -> None:
    host = {
        "status": BROWSER_LOGIN_STATUS_NEEDS_CREDENTIALS,
        "message": "保管箱中没有 example.com 的 agent 账号 carol",
    }
    with patch("app.tools.browser_tool._proxy") as proxy_factory:
        proxy_factory.return_value.browser_tool_login = AsyncMock(return_value=host)
        result = await browser.ainvoke({"action": "login", "domain": "example.com", "username": "carol"})

    assert result.startswith("保管箱中没有 example.com 的 agent 账号 carol")
    assert 'input_kind="credential"' in result


@pytest.mark.asyncio
async def test_proxy_puts_username_in_the_payload_only_when_given() -> None:
    sent: list[dict[str, Any]] = []

    async def _capture(self: Any, route: str, payload: dict[str, Any], timeout: float) -> dict[str, Any]:
        sent.append(payload)
        return {"status": "filled"}

    proxy = RustSecurityProxy("http://127.0.0.1:12345")
    with patch.object(RustSecurityProxy, "_browser_tool_call", _capture):
        await proxy.browser_tool_login(thread_id="t1", domain="example.com", submit=True, username="alice")
        await proxy.browser_tool_login(thread_id="t1", domain="example.com", submit=True)

    assert sent[0]["username"] == "alice"
    assert "username" not in sent[1]


def test_description_explains_account_choice() -> None:
    assert "needs_account_choice" in browser.description
    assert "candidates" in browser.description
