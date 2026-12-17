from __future__ import annotations

import pytest

from app.agent.nodes.tool_node import (
    SAFETY_OVERRIDE_METADATA_KEY,
    resolve_safety_confirmation,
    thread_safety_override,
)
from app.api.agent.contracts import MessageRequest
from app.config import config as app_config


@pytest.fixture
def global_safety(monkeypatch):
    def _set(value: bool) -> None:
        monkeypatch.setattr(app_config, "agent_safety_confirmation_enabled", value)

    return _set


def test_no_override_follows_global_setting(global_safety):
    global_safety(True)
    assert resolve_safety_confirmation(thread_safety_override({}, {})) is True
    global_safety(False)
    assert resolve_safety_confirmation(thread_safety_override({}, {})) is False


@pytest.mark.parametrize("override", [True, False])
def test_thread_override_wins_over_global(global_safety, override):
    global_safety(not override)
    state = {"safety_confirmation_override": override}
    assert resolve_safety_confirmation(thread_safety_override(state, {})) is override
    # 只读不写：全局设置保持原样。
    assert app_config.agent_safety_confirmation_enabled is (not override)


def test_subagent_inherits_override_from_parent_metadata(global_safety):
    global_safety(False)
    inherited = {SAFETY_OVERRIDE_METADATA_KEY: True}
    assert thread_safety_override({}, inherited) is True
    assert resolve_safety_confirmation(thread_safety_override({}, inherited)) is True


def test_own_state_beats_inherited_metadata():
    state = {"safety_confirmation_override": False}
    assert thread_safety_override(state, {SAFETY_OVERRIDE_METADATA_KEY: True}) is False


def test_request_contract_accepts_optional_override():
    fields = MessageRequest.model_fields
    assert "safety_confirmation" in fields
    assert fields["safety_confirmation"].default is None
