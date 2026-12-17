"""宿主能力在周期起点随 mode_profile 冻结，但不进 mode_signature、不开新周期。"""

from __future__ import annotations

from app.agent.context.context_cycle import (
    CYCLE_DEFINING_FIELDS,
    MODE_PROFILE_KEY,
    frozen_mode_state,
    mode_profile,
    needs_new_cycle,
    start_cycle,
)
from app.agent.services.host_capability_policy import (
    AVAILABLE,
    CAPABILITY_FIELDS,
    HOST_CAPABILITIES_KEY,
    SCREEN_CAPTURE,
)

_ALL = {name: AVAILABLE for name in CAPABILITY_FIELDS}
_NO_SCREEN = {**_ALL, SCREEN_CAPTURE: "no_display"}
_BASE_STATE = {"chat_mode": "agent", "mode_signature": "agent:lite"}


def test_profile_shape_is_unchanged_without_capabilities() -> None:
    assert HOST_CAPABILITIES_KEY not in mode_profile(_BASE_STATE)


def test_profile_records_the_full_snapshot_without_touching_the_signature() -> None:
    profile = mode_profile({**_BASE_STATE, HOST_CAPABILITIES_KEY: {SCREEN_CAPTURE: "no_display"}})
    assert profile[HOST_CAPABILITIES_KEY] == _NO_SCREEN
    assert profile["mode_signature"] == "agent:lite"
    assert mode_profile({**_BASE_STATE, HOST_CAPABILITIES_KEY: None})[HOST_CAPABILITIES_KEY] == _ALL
    assert HOST_CAPABILITIES_KEY not in CYCLE_DEFINING_FIELDS


def test_capability_change_does_not_open_a_new_cycle() -> None:
    frozen = mode_profile({**_BASE_STATE, HOST_CAPABILITIES_KEY: _ALL})
    cycle = start_cycle(anchor="", snapshot="s", baseline={MODE_PROFILE_KEY: frozen})
    live = mode_profile({**_BASE_STATE, HOST_CAPABILITIES_KEY: _NO_SCREEN})
    assert not needs_new_cycle(cycle, "", live)


def test_frozen_state_carries_the_cycle_start_capabilities() -> None:
    frozen = mode_profile({**_BASE_STATE, HOST_CAPABILITIES_KEY: _ALL})
    cycle = start_cycle(anchor="", snapshot="s", baseline={MODE_PROFILE_KEY: frozen})
    state = {"chat_mode": "agent", HOST_CAPABILITIES_KEY: _NO_SCREEN, "context_cycle": cycle.to_payload()}
    assert frozen_mode_state(state)[HOST_CAPABILITIES_KEY] == _ALL


def test_cycle_started_before_capabilities_freezes_them_as_all_available() -> None:
    legacy = mode_profile(_BASE_STATE)
    cycle = start_cycle(anchor="", snapshot="s", baseline={MODE_PROFILE_KEY: legacy})
    state = {"chat_mode": "agent", HOST_CAPABILITIES_KEY: _NO_SCREEN, "context_cycle": cycle.to_payload()}
    assert frozen_mode_state(state)[HOST_CAPABILITIES_KEY] is None
    without = {"chat_mode": "agent", "context_cycle": cycle.to_payload()}
    assert HOST_CAPABILITIES_KEY not in frozen_mode_state(without)
