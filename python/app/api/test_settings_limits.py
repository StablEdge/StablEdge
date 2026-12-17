"""GET /settings/general 带 ``limits`` 与 ``card_timeout_categories``；PUT 的校验与 ``limits`` 同源。"""

from __future__ import annotations

import unittest

from pydantic import ValidationError

from app.agent.services.card_timeouts import CARD_TIMEOUT_CATEGORIES
from app.api.settings_limits import (
    APPROVAL_TIMEOUT_SECONDS_MAX,
    APPROVAL_TIMEOUT_SECONDS_MIN,
    LIMIT_MAX,
    LIMIT_MAX_CHARS,
    LIMIT_MAX_ITEMS,
    LIMIT_MIN,
    MAX_ITERATIONS_MAX,
    MAX_ITERATIONS_MIN,
    general_limits,
)
from app.api.settings_routes import GeneralConfigUpdate, get_general
from app.tools.delegate_constants import (
    SUBAGENT_CONCURRENCY_MIN,
    SUBAGENT_MAX_PARALLEL_CALLS,
    SUBAGENT_SHADOW_RULE_MAX_CHARS,
    SUBAGENT_SHADOW_RULES_MAX,
)


class GeneralLimitsTests(unittest.IsolatedAsyncioTestCase):
    async def test_get_general_returns_limits_and_categories(self) -> None:
        resp = await get_general()
        self.assertEqual(resp.data.limits, general_limits())
        self.assertEqual(resp.data.card_timeout_categories, list(CARD_TIMEOUT_CATEGORIES))

    async def test_limits_wire_shape(self) -> None:
        dumped = (await get_general()).data.model_dump(mode="json")
        limits = dumped["limits"]
        self.assertEqual(
            limits["max_iterations"], {LIMIT_MIN: MAX_ITERATIONS_MIN, LIMIT_MAX: MAX_ITERATIONS_MAX}
        )
        self.assertEqual(
            limits["approval_timeout_seconds"],
            {LIMIT_MIN: APPROVAL_TIMEOUT_SECONDS_MIN, LIMIT_MAX: APPROVAL_TIMEOUT_SECONDS_MAX},
        )
        self.assertEqual(
            limits["subagent_max_concurrency"],
            {LIMIT_MIN: SUBAGENT_CONCURRENCY_MIN, LIMIT_MAX: SUBAGENT_MAX_PARALLEL_CALLS},
        )
        self.assertEqual(
            limits["subagent_shadow_excludes"],
            {LIMIT_MAX_ITEMS: SUBAGENT_SHADOW_RULES_MAX, LIMIT_MAX_CHARS: SUBAGENT_SHADOW_RULE_MAX_CHARS},
        )
        self.assertIn("card_timeout_categories", dumped)

    def test_max_iterations_range_matches_frontend(self) -> None:
        # 前端 generalSettings.ts：MAX_ITERATIONS_MIN = 0、MAX_ITERATIONS_MAX = 999。
        self.assertEqual((MAX_ITERATIONS_MIN, MAX_ITERATIONS_MAX), (0, 999))
        self.assertEqual(GeneralConfigUpdate(max_iterations=MAX_ITERATIONS_MIN).max_iterations, 0)
        self.assertEqual(GeneralConfigUpdate(max_iterations=MAX_ITERATIONS_MAX).max_iterations, 999)
        with self.assertRaises(ValidationError):
            GeneralConfigUpdate(max_iterations=MAX_ITERATIONS_MIN - 1)
        with self.assertRaises(ValidationError):
            GeneralConfigUpdate(max_iterations=MAX_ITERATIONS_MAX + 1)

    def test_approval_timeout_validation_uses_the_same_constants(self) -> None:
        with self.assertRaises(ValidationError):
            GeneralConfigUpdate(approval_timeout_seconds=APPROVAL_TIMEOUT_SECONDS_MIN - 1)
        with self.assertRaises(ValidationError):
            GeneralConfigUpdate(approval_timeout_seconds=APPROVAL_TIMEOUT_SECONDS_MAX + 1)


if __name__ == "__main__":
    unittest.main()
