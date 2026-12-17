"""模型槽位解析的回落语义测试。

重点锁两件事：

1. `planner` / `critic` / `subagent` 未设置时回落 `agent`；
2. `agent` 必须为真实模型 key，空串、缺键和 `auto` 都会被拒绝。
"""

from __future__ import annotations

import unittest

from app.agent.model_slots import (
    MODEL_ROLE_SLOTS,
    SLOT_AGENT,
    SLOT_CRITIC,
    SLOT_PLANNER,
    SLOT_SUBAGENT,
    SLOT_SUBAGENT_DEEP,
    SLOT_SUBAGENT_FAST,
    SLOT_VISION,
    VISION_ROUTED_MODEL_KEY,
    slot_model,
    slot_model_or_agent,
)


class SlotModelTests(unittest.TestCase):
    def test_returns_slot_value(self) -> None:
        self.assertEqual(slot_model({SLOT_AGENT: "a/x"}, SLOT_AGENT), "a/x")

    def test_missing_slot_without_fallback_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            slot_model({}, SLOT_AGENT)
        with self.assertRaises(ValueError):
            slot_model(None, SLOT_AGENT)

    def test_empty_and_auto_are_rejected(self) -> None:
        for value in ("", "auto", " AUTO "):
            with self.subTest(value=value), self.assertRaises(ValueError):
                slot_model({SLOT_AGENT: value}, SLOT_AGENT)

    def test_explicit_fallback_is_used(self) -> None:
        self.assertEqual(
            slot_model({}, SLOT_VISION, fallback=VISION_ROUTED_MODEL_KEY),
            VISION_ROUTED_MODEL_KEY,
        )


class SlotModelOrAgentTests(unittest.TestCase):
    def test_slot_value_wins_over_agent(self) -> None:
        config = {SLOT_AGENT: "a/agent", SLOT_PLANNER: "p/planner"}
        self.assertEqual(slot_model_or_agent(config, SLOT_PLANNER), "p/planner")

    def test_unset_slot_falls_back_to_agent(self) -> None:
        config = {SLOT_AGENT: "a/agent"}
        for slot in (SLOT_PLANNER, SLOT_CRITIC, SLOT_SUBAGENT):
            with self.subTest(slot=slot):
                self.assertEqual(slot_model_or_agent(config, slot), "a/agent")

    def test_empty_slot_falls_back_to_agent(self) -> None:
        config = {SLOT_AGENT: "a/agent", SLOT_CRITIC: ""}
        self.assertEqual(slot_model_or_agent(config, SLOT_CRITIC), "a/agent")

    def test_both_unset_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            slot_model_or_agent({}, SLOT_PLANNER)


class SlotRegistryTests(unittest.TestCase):
    def test_all_declared_slots_are_registered(self) -> None:
        self.assertEqual(
            MODEL_ROLE_SLOTS,
            (
                SLOT_AGENT,
                SLOT_PLANNER,
                SLOT_CRITIC,
                SLOT_SUBAGENT_FAST,
                SLOT_SUBAGENT,
                SLOT_SUBAGENT_DEEP,
                SLOT_VISION,
            ),
        )

    def test_slot_names_are_unique(self) -> None:
        self.assertEqual(len(set(MODEL_ROLE_SLOTS)), len(MODEL_ROLE_SLOTS))

    def test_agent_is_the_fallback_target_and_comes_first(self) -> None:
        # 顺序即设置页角色行的渲染顺序（前端 AGENT_SLOTS 与之对齐）；agent 是所有
        # 其它槽的回落目标，排首位以对应「兜底」语义。
        self.assertEqual(MODEL_ROLE_SLOTS[0], SLOT_AGENT)


if __name__ == "__main__":
    unittest.main()
