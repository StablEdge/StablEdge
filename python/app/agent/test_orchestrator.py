"""`orchestrator.normalize_plan_payload` 的编排必要性裁决(plan_needed)单测。

三路径:planner 显式判定无需编排 / 字段缺省(plan 模式向后兼容)/
显式需要编排。重点锁住"无需编排时不得伪造兜底 todos"——否则「你好」
也会被推进完整编排循环(问题二根因之一)。
"""

from __future__ import annotations

import unittest

from app.agent.orchestrator import normalize_plan_payload


class PlanNeededNormalizationTests(unittest.TestCase):
    def test_plan_not_needed_skips_fabricated_todos(self) -> None:
        plan = normalize_plan_payload(
            {"plan_needed": False, "reason": "问候语,直接回答即可"},
            original_request="你好",
        )
        self.assertIs(plan["plan_needed"], False)
        self.assertEqual(plan["skip_reason"], "问候语,直接回答即可")
        # 关键:不得伪造「明确目标和边界」三连兜底 todos。
        self.assertEqual(plan["todos"], [])

    def test_missing_plan_needed_defaults_to_true_with_fallback_todos(self) -> None:
        # plan 模式 prompt 不产出该字段:缺省视为需要编排,兜底 todos 行为不变。
        plan = normalize_plan_payload({}, original_request="做报表")
        self.assertIs(plan["plan_needed"], True)
        self.assertEqual(plan["skip_reason"], "")
        self.assertEqual(len(plan["todos"]), 3)

    def test_non_bool_plan_needed_treated_as_true(self) -> None:
        # 病态输入("false" 字符串等)宁可多编排,不可漏编排真任务。
        plan = normalize_plan_payload({"plan_needed": "false"}, original_request="做报表")
        self.assertIs(plan["plan_needed"], True)

    def test_plan_needed_true_keeps_real_todos(self) -> None:
        plan = normalize_plan_payload(
            {
                "plan_needed": True,
                "todos": [{"id": "todo-1", "content": "生成报表", "status": "pending"}],
            },
            original_request="做报表",
        )
        self.assertIs(plan["plan_needed"], True)
        self.assertEqual(len(plan["todos"]), 1)
        self.assertEqual(plan["todos"][0]["content"], "生成报表")


if __name__ == "__main__":
    unittest.main()
