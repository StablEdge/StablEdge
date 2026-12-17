"""插件来源轮次（Q459）的请求校验：带 `plugin_origin` 只能是一次普通的 Agent Lite 发送。"""

from __future__ import annotations

from typing import Any, get_args

import pytest
from pydantic import ValidationError

from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT, MODE_PLAN
from app.api.agent import contracts, plugin_origin
from app.api.agent.capability_contracts import CapabilityRequestFields
from app.api.agent.contracts import MessageRequest
from app.api.agent.plugin_origin import (
    CHAT_MODE_FIELD,
    LITE_TURN_UNSET_FIELDS,
    PLUGIN_ORIGIN_FIELD,
    REJECT_CHAT_MODE,
    REJECT_COMPACT_ONLY,
    REJECT_FOCUS,
    REJECT_HARNESS,
    REJECT_HARNESS_RESUME,
    REJECT_PLAN_CONTEXT,
    REJECT_RESUME,
    REJECT_SYSTEM_ORIGIN,
    REJECT_TASK_BUILDER,
    REJECT_TEAM,
    REJECT_UNATTENDED,
    SURFACE_KIND_PAGE,
    SURFACE_KIND_WINDOW,
    SURFACE_KIND_WORKSPACE,
    PluginOrigin,
    PluginSurfaceKind,
    lite_turn_violation,
)

PLACEHOLDER_CONTENT = "placeholder-body-text"
PLACEHOLDER_PLAN_ID = "plan-placeholder"
UNKNOWN_CHAT_MODE = "mode-placeholder"
PEER_MESSAGE_ORIGIN = "peer_message"
PLAN_CONTEXT: dict[str, str] = {"key-placeholder": "value-placeholder"}
ROLE: dict[str, str] = {"id": "role-placeholder", "name": "name-placeholder", "capability": "readonly"}
#: 形状合法的团队快照，走 MessageRequest 的正常字段校验。
TEAM: dict[str, Any] = {
    "team_id": "team-placeholder",
    "team_name": "team-name-placeholder",
    "budget_tokens": 0,
    "lead": ROLE,
    "members": [ROLE],
}
#: 布尔开关显式写 False 的插件轮次应当被接受：只拒真值。
EXPLICIT_FALSE_FIELDS: dict[str, bool] = {
    "resume": False,
    "harness_resume": False,
    "compact_only": False,
    "harness": False,
    "task_builder": False,
    "unattended": False,
}
ORIGIN: dict[str, str] = {
    "plugin_id": "plugin-placeholder",
    "instance_id": "instance-placeholder",
    "run_id": "run-placeholder",
    "surface_kind": SURFACE_KIND_WORKSPACE,
}
BASE_PAYLOAD: dict[str, Any] = {
    "thread_id": "thread-placeholder",
    "content": PLACEHOLDER_CONTENT,
    "model_key": "model-placeholder",
}
#: 每个条件单独一条：(覆盖字段, 期望的拒绝原因)。team 另有完整校验与 model_construct 两条用例。
NON_LITE_CASES: list[tuple[dict[str, Any], str]] = [
    ({"chat_mode": MODE_CHAT}, REJECT_CHAT_MODE),
    ({"chat_mode": MODE_PLAN}, REJECT_CHAT_MODE),
    ({"chat_mode": UNKNOWN_CHAT_MODE}, REJECT_CHAT_MODE),
    ({"harness": True}, REJECT_HARNESS),
    ({"task_builder": True}, REJECT_TASK_BUILDER),
    ({"focus": {}}, REJECT_FOCUS),
    ({"unattended": True}, REJECT_UNATTENDED),
    ({"resume": True}, REJECT_RESUME),
    ({"harness_resume": True, "harness_plan_id": PLACEHOLDER_PLAN_ID}, REJECT_HARNESS_RESUME),
    ({"compact_only": True}, REJECT_COMPACT_ONLY),
    ({"system_origin": PEER_MESSAGE_ORIGIN}, REJECT_SYSTEM_ORIGIN),
    ({"plan_context": PLAN_CONTEXT}, REJECT_PLAN_CONTEXT),
    ({"plan_context": {}}, REJECT_PLAN_CONTEXT),
]


@pytest.fixture(autouse=True)
def _accept_placeholder_model_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """模型 key 的具体校验不是这里要测的：占位串原样放行。"""
    monkeypatch.setattr(contracts, "require_concrete_model_key", lambda value: str(value))


def _request(*, with_origin: bool, **overrides: Any) -> MessageRequest:
    payload = {**BASE_PAYLOAD, **overrides}
    if with_origin:
        payload[PLUGIN_ORIGIN_FIELD] = dict(ORIGIN)
    return MessageRequest.model_validate(payload)


@pytest.mark.parametrize("surface_kind", [SURFACE_KIND_WORKSPACE, SURFACE_KIND_PAGE, SURFACE_KIND_WINDOW])
def test_plain_lite_send_with_origin_passes(surface_kind: str) -> None:
    origin = {**ORIGIN, "surface_kind": surface_kind}

    req = MessageRequest.model_validate({**BASE_PAYLOAD, PLUGIN_ORIGIN_FIELD: origin})

    assert req.plugin_origin == PluginOrigin(**origin)
    assert req.chat_mode == MODE_AGENT
    assert lite_turn_violation(req) is None


@pytest.mark.parametrize(("overrides", "reason"), NON_LITE_CASES)
def test_non_lite_turn_with_origin_is_rejected(overrides: dict[str, Any], reason: str) -> None:
    with pytest.raises(ValidationError) as caught:
        _request(with_origin=True, **overrides)

    messages = [str(error["msg"]) for error in caught.value.errors()]
    assert any(reason in message for message in messages)
    assert all(PLACEHOLDER_CONTENT not in message for message in messages)


def test_team_turn_with_origin_is_rejected() -> None:
    req = MessageRequest.model_construct(**BASE_PAYLOAD, plugin_origin=PluginOrigin(**ORIGIN), team=object())

    assert lite_turn_violation(req) == REJECT_TEAM


def test_team_turn_with_origin_is_rejected_through_full_validation() -> None:
    # 同一份 team 不带来源时能通过字段校验：带来源时的拒绝只可能来自来源校验器。
    assert _request(with_origin=False, team=TEAM).team is not None

    with pytest.raises(ValidationError) as caught:
        _request(with_origin=True, team=TEAM)

    messages = [str(error["msg"]) for error in caught.value.errors()]
    assert len(messages) == 1
    assert REJECT_TEAM in messages[0]


def test_legacy_shape_request_without_new_fields_passes() -> None:
    req = MessageRequest.model_validate(dict(BASE_PAYLOAD))

    assert req.plugin_origin is None
    assert PLUGIN_ORIGIN_FIELD not in req.model_fields_set
    assert req.chat_mode == MODE_AGENT


def test_origin_turn_with_explicit_false_flags_passes() -> None:
    req = _request(with_origin=True, **EXPLICIT_FALSE_FIELDS)

    assert req.plugin_origin == PluginOrigin(**ORIGIN)
    assert {name: getattr(req, name) for name in EXPLICIT_FALSE_FIELDS} == EXPLICIT_FALSE_FIELDS
    assert lite_turn_violation(req) is None


@pytest.mark.parametrize(("overrides", "_reason"), NON_LITE_CASES)
def test_same_fields_without_origin_behave_as_before(overrides: dict[str, Any], _reason: str) -> None:
    req = _request(with_origin=False, **overrides)

    assert req.plugin_origin is None
    for field_name, value in overrides.items():
        if field_name != "focus":
            assert getattr(req, field_name) == value
    if "focus" in overrides:
        assert req.focus is not None


def test_validator_returns_before_reading_mode_fields_without_origin(monkeypatch: pytest.MonkeyPatch) -> None:
    def _must_not_run(_request: object) -> str | None:
        raise AssertionError("lite_turn_violation must not run without plugin_origin")

    monkeypatch.setattr(plugin_origin, "lite_turn_violation", _must_not_run)

    req = _request(with_origin=False, harness=True, chat_mode=MODE_CHAT)

    assert req.harness is True


def test_constrained_field_names_exist_on_message_request() -> None:
    names = [PLUGIN_ORIGIN_FIELD, CHAT_MODE_FIELD, *(name for name, _unset, _reason in LITE_TURN_UNSET_FIELDS)]

    assert [name for name in names if name not in MessageRequest.model_fields] == []


def test_unset_values_are_message_request_defaults() -> None:
    assert MessageRequest.model_fields[CHAT_MODE_FIELD].default == MODE_AGENT
    for field_name, unset_value, _reason in LITE_TURN_UNSET_FIELDS:
        assert MessageRequest.model_fields[field_name].default is unset_value


def test_existing_field_order_and_extra_policy_unchanged() -> None:
    own_fields = list(MessageRequest.__annotations__)
    expected = [*CapabilityRequestFields.model_fields, PLUGIN_ORIGIN_FIELD, *own_fields]

    assert list(MessageRequest.model_fields) == expected
    assert MessageRequest.model_config.get("extra") is None
    assert MessageRequest.model_fields[PLUGIN_ORIGIN_FIELD].default is None


def test_surface_kind_constants_match_literal() -> None:
    assert get_args(PluginSurfaceKind) == (SURFACE_KIND_WORKSPACE, SURFACE_KIND_PAGE, SURFACE_KIND_WINDOW)


@pytest.mark.parametrize(
    "origin",
    [
        {**ORIGIN, "surface_kind": "surface-placeholder"},
        {**ORIGIN, "plugin_id": ""},
        {**ORIGIN, "instance_id": ""},
        {**ORIGIN, "run_id": ""},
        {**ORIGIN, "extra_key": "value-placeholder"},
        {key: value for key, value in ORIGIN.items() if key != "run_id"},
    ],
)
def test_malformed_origin_is_rejected(origin: dict[str, str]) -> None:
    with pytest.raises(ValidationError):
        MessageRequest.model_validate({**BASE_PAYLOAD, PLUGIN_ORIGIN_FIELD: origin})
