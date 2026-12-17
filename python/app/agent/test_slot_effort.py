"""按槽位取思考强度：同模型不同槽互不影响、回落跟随、模型对不上不注入。"""

from __future__ import annotations

import unittest

from app.agent.context.harness_llm import ROLE_PLANNER, ROLE_REVIEW, ROLE_SUMMARY
from app.agent.model_slots import SLOT_AGENT, SLOT_CRITIC, SLOT_PLANNER, SLOT_SUBAGENT, SLOT_SUBAGENT_FAST
from app.agent.slot_effort import (
    CRITIC_SLOTS,
    PLANNER_SLOTS,
    bind_effort,
    effort_params,
    purpose_slot_effort,
    role_effort_params,
    slot_effort,
)
from app.agent.subagents import TIER_FAST
from app.config import model_assignments
from app.llm.proxy.constants import PARAM_REASONING_EFFORT, PARAM_THINKING, THINKING_ENABLED
from app.llm.proxy.context import current_request_purpose
from app.tools.delegate_contracts import _build_subagent_initial_state
from app.tools.delegate_overrides import tier_effort_slots


class _FakeLlm:
    def __init__(self) -> None:
        self.bound: dict[str, str] | None = None

    def bind(self, **kwargs: str) -> _FakeLlm:
        self.bound = kwargs
        return self


class SlotEffortTests(unittest.TestCase):
    def setUp(self) -> None:
        model_assignments.clear()

    def tearDown(self) -> None:
        model_assignments.clear()

    def _assign(self, slot: str, model: str, effort: str | None = None) -> None:
        model_assignments.set(slot, model)
        model_assignments.set_effort(slot, effort)

    def test_same_model_on_two_slots_uses_each_slots_effort(self) -> None:
        self._assign(SLOT_PLANNER, "m", "high")
        self._assign(SLOT_CRITIC, "m", "low")

        self.assertEqual(slot_effort("m", PLANNER_SLOTS), "high")
        self.assertEqual(slot_effort("m", CRITIC_SLOTS), "low")

    def test_unset_slot_follows_the_slot_it_falls_back_to(self) -> None:
        self._assign(SLOT_AGENT, "m", "medium")
        self.assertEqual(slot_effort("m", CRITIC_SLOTS), "medium")

        self._assign(SLOT_SUBAGENT, "s", "high")
        self.assertEqual(slot_effort("s", tier_effort_slots(TIER_FAST)), "high")
        self._assign(SLOT_SUBAGENT_FAST, "s", None)
        self.assertIsNone(slot_effort("s", tier_effort_slots(TIER_FAST)))

    def test_model_other_than_the_assigned_one_gets_no_effort(self) -> None:
        # 对话里 agent 槽被对话区选的模型覆盖时，设置页 agent 槽的档位不能套过去。
        self._assign(SLOT_AGENT, "settings-model", "high")
        self.assertIsNone(slot_effort("chat-model", CRITIC_SLOTS))

    def test_role_and_purpose_lookup(self) -> None:
        self._assign(SLOT_PLANNER, "m", "high")
        self._assign(SLOT_CRITIC, "m", "low")

        self.assertEqual(
            role_effort_params(ROLE_PLANNER, "m"),
            {PARAM_THINKING: THINKING_ENABLED, PARAM_REASONING_EFFORT: "high"},
        )
        # 收尾总结走 critic 槽：快照计入的 options 必须与实际绑定的参数一致。
        self.assertEqual(role_effort_params(ROLE_SUMMARY, "m"), effort_params(slot_effort("m", CRITIC_SLOTS)))
        self.assertEqual(role_effort_params(ROLE_SUMMARY, "m")[PARAM_REASONING_EFFORT], "low")
        token = current_request_purpose.set(ROLE_REVIEW)
        try:
            self.assertEqual(purpose_slot_effort("m"), "low")
        finally:
            current_request_purpose.reset(token)
        self.assertIsNone(purpose_slot_effort("m"))

    def test_bind_only_when_there_is_an_effort(self) -> None:
        llm = _FakeLlm()
        self.assertIs(bind_effort(llm, None), llm)
        self.assertIsNone(llm.bound)
        bind_effort(llm, "high")
        self.assertEqual(llm.bound, effort_params("high"))
        self.assertEqual(effort_params(""), {})

    def test_subagent_initial_state_carries_the_tier_effort(self) -> None:
        self._assign(SLOT_SUBAGENT, "s", "low")
        self._assign(SLOT_SUBAGENT_FAST, "s", "high")
        common = {
            "restored_state": {},
            "task": "t",
            "spec_skills": None,
            "capability": "readonly",
            "active_skills": [],
            "max_iterations": 1,
            "model_config": {},
            "sub_model": "s",
            "sub_supports_vision": False,
            "worker_id": "w",
            "instance_thread_id": "i",
            "instance_label": "l",
            "parent_thread_id": "p",
            "project_snapshot": {},
            "project_fingerprint": "",
        }

        self.assertEqual(_build_subagent_initial_state(**common)["reasoning_effort"], "low")
        fast = _build_subagent_initial_state(**common, effort_slots=tier_effort_slots(TIER_FAST))
        self.assertEqual(fast["reasoning_effort"], "high")
        self.assertIsNone(_build_subagent_initial_state(**common, effort_slots=())["reasoning_effort"])


if __name__ == "__main__":
    unittest.main()
