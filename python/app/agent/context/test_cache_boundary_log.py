"""每次 decide 一条 ``cache_boundary_decision`` 结构化日志：键名稳定、只含 hash 与数字。"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

import pytest

from app.agent.context.cache_boundary import build_cache_snapshot, cache_boundary_coordinator
from app.agent.context.cache_boundary_constants import (
    BOUNDARY_LOG_CONVERSATION,
    BOUNDARY_LOG_CURRENT_EPOCH,
    BOUNDARY_LOG_CURRENT_STRUCTURE,
    BOUNDARY_LOG_CURRENT_SYSTEM,
    BOUNDARY_LOG_CURRENT_TOOLS,
    BOUNDARY_LOG_EPOCH_BUMP_EVENT,
    BOUNDARY_LOG_EVENT,
    BOUNDARY_LOG_FINGERPRINT_CHARS,
    BOUNDARY_LOG_LEGACY,
    BOUNDARY_LOG_PREVIOUS_EPOCH,
    BOUNDARY_LOG_PREVIOUS_STRUCTURE,
    BOUNDARY_LOG_PREVIOUS_SYSTEM,
    BOUNDARY_LOG_PREVIOUS_TOOLS,
    BOUNDARY_LOG_REASONS,
    BOUNDARY_LOG_STATE_MISSING,
)
from app.agent.context.cache_boundary_log import short_fingerprint
from app.logging_redaction import log_digest
from app.primitives.messages import HumanMessage

_LOGGER = "app.agent.context.cache_boundary_log"
_THREAD = "thread-plaintext-id-0001"
_SYSTEM_TEXT = "SECRET SYSTEM PROMPT BODY"
_USER_TEXT = "user message body with token sk-should-not-leak"
_ALL_KEYS = {
    BOUNDARY_LOG_CONVERSATION,
    BOUNDARY_LOG_REASONS,
    BOUNDARY_LOG_PREVIOUS_EPOCH,
    BOUNDARY_LOG_CURRENT_EPOCH,
    BOUNDARY_LOG_PREVIOUS_SYSTEM,
    BOUNDARY_LOG_CURRENT_SYSTEM,
    BOUNDARY_LOG_PREVIOUS_TOOLS,
    BOUNDARY_LOG_CURRENT_TOOLS,
    BOUNDARY_LOG_PREVIOUS_STRUCTURE,
    BOUNDARY_LOG_CURRENT_STRUCTURE,
    BOUNDARY_LOG_LEGACY,
    BOUNDARY_LOG_STATE_MISSING,
}


def _snapshot(system: str = _SYSTEM_TEXT) -> Any:
    return build_cache_snapshot(
        system_content=system, tools=[], messages=[HumanMessage(content=_USER_TEXT)], model_key="model"
    )


def _decide_and_capture(caplog: pytest.LogCaptureFixture, **kwargs: Any) -> tuple[Any, dict[str, Any], str]:
    caplog.clear()
    with caplog.at_level(logging.INFO, logger=_LOGGER):
        decision = cache_boundary_coordinator.decide(namespace=_THREAD, **kwargs)
    [record] = [r for r in caplog.records if r.name == _LOGGER and r.levelno == logging.INFO]
    message = record.getMessage()
    event, payload = message.split(" ", 1)
    assert event == BOUNDARY_LOG_EVENT
    return decision, json.loads(payload), message


def test_unchanged_boundary_logs_both_sides(caplog: pytest.LogCaptureFixture) -> None:
    previous = _snapshot()
    decision, fields, _ = _decide_and_capture(
        caplog, current_epoch=81, previous_snapshot=previous, current_snapshot=_snapshot()
    )
    assert set(fields) == _ALL_KEYS
    assert fields[BOUNDARY_LOG_PREVIOUS_EPOCH] == 81
    assert fields[BOUNDARY_LOG_CURRENT_EPOCH] == decision.final_epoch == 81
    assert fields[BOUNDARY_LOG_REASONS] == []
    assert fields[BOUNDARY_LOG_PREVIOUS_SYSTEM] == fields[BOUNDARY_LOG_CURRENT_SYSTEM]
    assert fields[BOUNDARY_LOG_CURRENT_SYSTEM] == short_fingerprint(previous.system_fingerprint)
    assert len(fields[BOUNDARY_LOG_CURRENT_TOOLS]) == BOUNDARY_LOG_FINGERPRINT_CHARS
    assert fields[BOUNDARY_LOG_LEGACY] is False and fields[BOUNDARY_LOG_STATE_MISSING] is False
    assert fields[BOUNDARY_LOG_CONVERSATION] == log_digest(_THREAD)


def test_system_change_logs_reason_and_new_epoch(caplog: pytest.LogCaptureFixture) -> None:
    decision, fields, _ = _decide_and_capture(
        caplog, current_epoch=81, previous_snapshot=_snapshot(), current_snapshot=_snapshot("other system")
    )
    assert fields[BOUNDARY_LOG_CURRENT_EPOCH] == decision.final_epoch == 82
    assert fields[BOUNDARY_LOG_REASONS] == list(decision.boundary_reasons) != []
    assert fields[BOUNDARY_LOG_PREVIOUS_SYSTEM] != fields[BOUNDARY_LOG_CURRENT_SYSTEM]


def test_legacy_structure_branch_is_flagged(caplog: pytest.LogCaptureFixture) -> None:
    _, fields, _ = _decide_and_capture(
        caplog,
        current_epoch=79,
        previous_snapshot=None,
        current_snapshot=_snapshot(),
        previous_structure_fingerprint="sha256:" + "a" * 64,
    )
    assert fields[BOUNDARY_LOG_LEGACY] is True and fields[BOUNDARY_LOG_STATE_MISSING] is False
    assert fields[BOUNDARY_LOG_PREVIOUS_STRUCTURE] == "a" * BOUNDARY_LOG_FINGERPRINT_CHARS
    assert fields[BOUNDARY_LOG_PREVIOUS_SYSTEM] == ""
    assert fields[BOUNDARY_LOG_PREVIOUS_EPOCH] == 79


def test_missing_state_is_flagged(caplog: pytest.LogCaptureFixture) -> None:
    _, fields, _ = _decide_and_capture(caplog, current_epoch=1, previous_snapshot=None, current_snapshot=_snapshot())
    assert fields[BOUNDARY_LOG_STATE_MISSING] is True and fields[BOUNDARY_LOG_LEGACY] is False
    assert fields[BOUNDARY_LOG_PREVIOUS_STRUCTURE] == ""


def test_log_line_has_no_content_ids_or_tokens(caplog: pytest.LogCaptureFixture) -> None:
    _, _, message = _decide_and_capture(
        caplog, current_epoch=5, previous_snapshot=_snapshot(), current_snapshot=_snapshot("changed")
    )
    for forbidden in (_THREAD, _SYSTEM_TEXT, _USER_TEXT, "sk-should-not-leak"):
        assert forbidden not in message
    # 完整指纹不进日志：只留截断后的短串。
    longer_than_short_fp = "[0-9a-f]{" + str(BOUNDARY_LOG_FINGERPRINT_CHARS + 1) + ",}"
    assert re.search(longer_than_short_fp, message) is None


def _bump_lines(caplog: pytest.LogCaptureFixture, **kwargs: Any) -> tuple[Any, list[str]]:
    caplog.clear()
    with caplog.at_level(logging.DEBUG, logger=_LOGGER):
        decision = cache_boundary_coordinator.decide(namespace=_THREAD, **kwargs)
    lines = [
        r.getMessage()
        for r in caplog.records
        if r.name == _LOGGER and r.levelno == logging.DEBUG and r.getMessage().startswith(BOUNDARY_LOG_EPOCH_BUMP_EVENT)
    ]
    return decision, lines


@pytest.mark.parametrize(
    ("overrides", "reason"),
    [
        ({"current_snapshot": _snapshot("other system")}, "system_changed"),
        ({"history_rewritten": True}, "history_rewritten"),
        ({"history_prefix_drift": True}, "history_prefix_drift"),
    ],
)
def test_epoch_bump_logs_reason_thread_and_epochs(
    caplog: pytest.LogCaptureFixture, overrides: dict[str, Any], reason: str
) -> None:
    kwargs: dict[str, Any] = {"current_epoch": 27, "previous_snapshot": _snapshot(), "current_snapshot": _snapshot()}
    decision, [line] = _bump_lines(caplog, **{**kwargs, **overrides})
    assert decision.final_epoch == 28
    assert f"thread={_THREAD}" in line and f"reasons={reason}" in line
    assert "previous_epoch=27" in line and "final_epoch=28" in line
    for forbidden in (_SYSTEM_TEXT, _USER_TEXT, "other system", "sk-should-not-leak", "sha256:"):
        assert forbidden not in line


def test_unchanged_boundary_logs_no_epoch_bump(caplog: pytest.LogCaptureFixture) -> None:
    _, lines = _bump_lines(caplog, current_epoch=27, previous_snapshot=_snapshot(), current_snapshot=_snapshot())
    assert lines == []


def test_short_fingerprint_handles_empty_and_unprefixed_values() -> None:
    assert short_fingerprint("") == ""
    assert short_fingerprint("abcdef") == "abcdef"
    assert short_fingerprint("sha256:" + "0123456789abcdef" * 4) == "0123456789ab"
