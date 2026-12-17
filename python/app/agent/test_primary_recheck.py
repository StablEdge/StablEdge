"""兜底粘滞期间定时回试主模型：读 state 定模型、写回粘滞字段、回试只发一次。"""

from __future__ import annotations

import unittest

from app.agent.model_failover import reset_failover_fields
from app.agent.model_failover_constants import (
    PRIMARY_RECHECK_DISABLED,
    PRIMARY_RECHECK_INTERVAL_SECONDS,
    STATE_FAILOVER_MODEL,
    STATE_FAILOVER_RECHECK_AT,
    STATE_FAILOVER_TRIED_MODELS,
)
from app.agent.primary_recheck import RECHECK_ONCE, TurnFailover, sticky_failover_fields, turn_model
from app.agent.rate_limit_types import RateLimitAction

_NOW = 10_000.0
_DUE = _NOW - 1.0
_LATER = _NOW + 1.0


def _sticky_state(recheck_at: float, sticky: str = "backup") -> dict:
    return {
        STATE_FAILOVER_MODEL: sticky,
        STATE_FAILOVER_TRIED_MODELS: ["primary"],
        STATE_FAILOVER_RECHECK_AT: recheck_at,
    }


class TurnModelTests(unittest.TestCase):
    def test_no_failover_uses_base(self) -> None:
        model, turn = turn_model({}, "primary", now=_NOW)
        self.assertEqual(model, "primary")
        self.assertEqual(turn, TurnFailover())

    def test_sticky_before_due_uses_backup(self) -> None:
        model, turn = turn_model(_sticky_state(_LATER), "primary", now=_NOW)
        self.assertEqual(model, "backup")
        self.assertFalse(turn.recheck_due)
        self.assertEqual(turn.tried, ("primary",))

    def test_sticky_when_due_tries_primary_first(self) -> None:
        model, turn = turn_model(_sticky_state(_DUE), "primary", now=_NOW)
        self.assertEqual(model, "primary")
        self.assertTrue(turn.recheck_due)
        self.assertEqual(turn.sticky, "backup")

    def test_unscheduled_or_disabled_never_due(self) -> None:
        for recheck_at in (0.0, PRIMARY_RECHECK_DISABLED):
            with self.subTest(recheck_at=recheck_at):
                model, turn = turn_model(_sticky_state(recheck_at), "primary", now=_NOW)
                self.assertEqual(model, "backup")
                self.assertFalse(turn.recheck_due)

    def test_sticky_equal_to_base_is_not_a_recheck(self) -> None:
        model, turn = turn_model(_sticky_state(_DUE, sticky="primary"), "primary", now=_NOW)
        self.assertEqual(model, "primary")
        self.assertFalse(turn.recheck_due)


class StickyFieldsTests(unittest.TestCase):
    def test_untouched_turn_writes_nothing(self) -> None:
        self.assertEqual(sticky_failover_fields("primary", "primary", TurnFailover(), now=_NOW), {})
        self.assertEqual(sticky_failover_fields("primary", "primary", [], now=_NOW), {})

    def test_first_switch_schedules_recheck(self) -> None:
        fields = sticky_failover_fields("primary", "backup", ["primary"], now=_NOW)
        self.assertEqual(
            fields,
            {
                STATE_FAILOVER_MODEL: "backup",
                STATE_FAILOVER_TRIED_MODELS: ["primary"],
                STATE_FAILOVER_RECHECK_AT: _NOW + PRIMARY_RECHECK_INTERVAL_SECONDS,
            },
        )

    def test_staying_on_same_backup_keeps_schedule(self) -> None:
        turn = TurnFailover(tried=("primary",), sticky="backup", recheck_at=_LATER)
        fields = sticky_failover_fields("primary", "backup", turn, now=_NOW)
        self.assertEqual(fields[STATE_FAILOVER_RECHECK_AT], _LATER)

    def test_moving_to_another_backup_restarts_schedule(self) -> None:
        turn = TurnFailover(tried=("primary", "backup"), sticky="backup", recheck_at=_LATER)
        fields = sticky_failover_fields("primary", "spare", turn, now=_NOW)
        self.assertEqual(fields[STATE_FAILOVER_MODEL], "spare")
        self.assertEqual(fields[STATE_FAILOVER_TRIED_MODELS], ["primary", "backup"])
        self.assertEqual(fields[STATE_FAILOVER_RECHECK_AT], _NOW + PRIMARY_RECHECK_INTERVAL_SECONDS)

    def test_disabled_recheck_stays_disabled_on_any_backup(self) -> None:
        turn = TurnFailover(tried=("primary", "backup"), sticky="backup", recheck_at=PRIMARY_RECHECK_DISABLED)
        fields = sticky_failover_fields("primary", "spare", turn, now=_NOW)
        self.assertEqual(fields[STATE_FAILOVER_RECHECK_AT], PRIMARY_RECHECK_DISABLED)

    def test_restored_clears_sticky(self) -> None:
        fields = sticky_failover_fields("primary", "primary", TurnFailover(restored=True), now=_NOW)
        self.assertEqual(fields, reset_failover_fields())

    def test_due_but_not_rechecked_writes_nothing(self) -> None:
        # 续写父请求的 fork 不做切换：到了回试时间也不回试，state 原样保留。
        turn = TurnFailover(tried=("primary",), sticky="backup", recheck_at=_DUE, recheck_due=True)
        self.assertEqual(sticky_failover_fields("primary", "primary", turn, now=_NOW), {})

    def test_failed_recheck_postpones_or_disables(self) -> None:
        turn = TurnFailover(tried=("primary",), sticky="backup", recheck_at=_DUE, recheck_due=True)
        postponed = turn.after_failed_recheck(overflow=False, now=_NOW)
        self.assertFalse(postponed.recheck_due)
        self.assertEqual(postponed.recheck_at, _NOW + PRIMARY_RECHECK_INTERVAL_SECONDS)
        disabled = turn.after_failed_recheck(overflow=True, now=_NOW)
        self.assertEqual(disabled.recheck_at, PRIMARY_RECHECK_DISABLED)


class RecheckOnceTests(unittest.IsolatedAsyncioTestCase):
    async def test_any_retryable_failure_hands_back_immediately(self) -> None:
        verdict = await RECHECK_ONCE.verdict(TimeoutError("slow"))
        self.assertIs(verdict.action, RateLimitAction.SWITCH)


if __name__ == "__main__":
    unittest.main()
