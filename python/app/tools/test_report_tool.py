"""report_result 工具与汇报格式化的单测。"""

from __future__ import annotations

import unittest

from app.tools.report_tool import (
    ALL_REPORT_TOOLS,
    REPORT_RESULT_TOOL_NAME,
    REPORT_SECTION_CONCLUSION,
    REPORT_SECTION_FINDINGS,
    REPORT_SECTION_REFERENCES,
    ReportResultInput,
    format_report,
    report_result,
)


class ReportToolContractTests(unittest.IsolatedAsyncioTestCase):
    def test_tool_name_and_schema(self) -> None:
        self.assertEqual(report_result.name, REPORT_RESULT_TOOL_NAME)
        self.assertIs(report_result.args_schema, ReportResultInput)
        self.assertIn(report_result, ALL_REPORT_TOOLS)

    def test_findings_and_references_are_optional(self) -> None:
        payload = ReportResultInput(conclusion="结论文本")
        self.assertEqual(payload.key_findings, [])
        self.assertEqual(payload.references, [])

    async def test_invocation_returns_ack_without_side_effects(self) -> None:
        # 工具执行只回确认文本(让子代理收尾),结构化数据由 delegate 摘走。
        out = await report_result.ainvoke({"conclusion": "X 方案可行", "key_findings": ["a"], "references": ["b"]})
        self.assertIn("结构化总结已提交", out)


class FormatReportTests(unittest.TestCase):
    def test_full_payload_renders_all_sections(self) -> None:
        text = format_report(
            {
                "conclusion": "X 方案可行",
                "key_findings": ["性能达标", "成本低 30%"],
                "references": ["docs/a.md", "https://example.com"],
            }
        )
        self.assertIn(REPORT_SECTION_CONCLUSION, text)
        self.assertIn("X 方案可行", text)
        self.assertIn(REPORT_SECTION_FINDINGS, text)
        self.assertIn("- 性能达标", text)
        self.assertIn(REPORT_SECTION_REFERENCES, text)
        self.assertIn("- https://example.com", text)

    def test_empty_lists_omit_their_sections(self) -> None:
        text = format_report({"conclusion": "只有结论"})
        self.assertIn(REPORT_SECTION_CONCLUSION, text)
        self.assertNotIn(REPORT_SECTION_FINDINGS, text)
        self.assertNotIn(REPORT_SECTION_REFERENCES, text)

    def test_missing_conclusion_returns_empty(self) -> None:
        # 非法入参走空串,由 delegate 回落末条消息路径。
        self.assertEqual(format_report({}), "")
        self.assertEqual(format_report({"conclusion": "  ", "key_findings": ["x"]}), "")

    def test_blank_items_are_dropped(self) -> None:
        text = format_report({"conclusion": "c", "key_findings": ["", "  ", "实"]})
        self.assertEqual(text.count("- "), 1)
        self.assertIn("- 实", text)


if __name__ == "__main__":
    unittest.main()
