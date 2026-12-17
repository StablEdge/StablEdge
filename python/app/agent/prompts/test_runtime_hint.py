from unittest.mock import AsyncMock, patch

import pytest

from app.agent.prompts.runtime_hint import get_runtime_hint_async


@pytest.mark.parametrize(
    ("configured_shell", "label"),
    [("cmd", "CMD"), ("power_shell", "PowerShell")],
)
@pytest.mark.asyncio
async def test_windows_runtime_hint_uses_host_default_shell(
    configured_shell: str,
    label: str,
) -> None:
    scope = AsyncMock(return_value={"workspace_kind": "local", "default_shell": configured_shell})
    with (
        patch("app.agent.prompts.scope_hint.get_cached_scope", scope),
        patch("app.agent.prompts.runtime_hint.platform.system", return_value="Windows"),
        patch("app.agent.prompts.runtime_hint.platform.release", return_value="11"),
    ):
        hint = await get_runtime_hint_async()

    # 需求变更（用户 16:20）：写出默认 shell，并说明 PowerShell 和 CMD 都可以按条选。
    assert hint.startswith("[Runtime: Windows 11. ")
    assert f"Default shell: {label}." in hint
    assert "accepts PowerShell or CMD per command" in hint
    assert '"power_shell" / "cmd"' in hint
    assert "use the syntax of the shell you run" in hint
    assert "must use" not in hint


@pytest.mark.asyncio
async def test_windows_runtime_hint_does_not_guess_when_scope_unavailable() -> None:
    scope = AsyncMock(return_value={})
    with (
        patch("app.agent.prompts.scope_hint.get_cached_scope", scope),
        patch("app.agent.prompts.runtime_hint.platform.system", return_value="Windows"),
        patch("app.agent.prompts.runtime_hint.platform.release", return_value="11"),
    ):
        hint = await get_runtime_hint_async()

    assert "Default shell could not be read" in hint
    assert "Default shell: PowerShell" not in hint


@pytest.mark.asyncio
async def test_macos_runtime_hint_mentions_only_posix_shells() -> None:
    scope = AsyncMock(return_value={"workspace_kind": "local", "default_shell": "power_shell"})
    with (
        patch("app.agent.prompts.scope_hint.get_cached_scope", scope),
        patch("app.agent.prompts.runtime_hint.platform.system", return_value="Darwin"),
        patch("app.agent.prompts.runtime_hint.platform.release", return_value="24.1.0"),
    ):
        hint = await get_runtime_hint_async()

    assert hint == "[Runtime: Darwin 24.1.0. Shell: bash/zsh; use POSIX shell syntax in terminal.execute.]"
    for windows_only in ("PowerShell", "CMD", "power_shell", "cmd"):
        assert windows_only not in hint


@pytest.mark.asyncio
async def test_runtime_hint_is_stable_across_agent_iterations() -> None:
    scope = AsyncMock(return_value={"workspace_kind": "local", "default_shell": "power_shell"})
    with (
        patch("app.agent.prompts.scope_hint.get_cached_scope", scope),
        patch("app.agent.prompts.runtime_hint.platform.system", return_value="Windows"),
        patch("app.agent.prompts.runtime_hint.platform.release", return_value="11"),
    ):
        first = await get_runtime_hint_async()
        second = await get_runtime_hint_async()

    assert first == second
    assert "current time" not in first.lower()
    assert "当前时间" not in first
