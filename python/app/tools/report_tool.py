"""report_result — 子代理唯一的"写"动作:向主 Agent 提交结构化总结。

研究子代理(见 ``prompts/modes/subagent_mode.py``)的工具面是只读检索 +
浏览器,本工具是它**唯一**能产生输出回流的通道:delegate 从子图消息流中
提取最后一次 ``report_result`` 调用的入参作为结构化总结(真相源是
**调用入参**而非"最后一条消息"——后者常是寒暄式收尾,不可靠)。

工具本身不落盘、无副作用:执行仅返回一段确认文本,让子代理知道汇报已
提交、可以结束;结构化数据由 delegate 侧经 ``format_report`` 摘走。
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from app.primitives.tools import StructuredTool

# 工具名跨 delegate 提取逻辑 / subagent prompt 引用,单点声明。
REPORT_RESULT_TOOL_NAME = "report_result"

# 总结格式化的小节标题(主 Agent 看到的回流文本形态;单一来源便于测试锁定)。
REPORT_SECTION_CONCLUSION = "## 结论"
REPORT_SECTION_FINDINGS = "## 关键发现"
REPORT_SECTION_REFERENCES = "## 来源引用"


class ReportResultInput(BaseModel):
    conclusion: str = Field(
        description=(
            "Self-contained final conclusion in the user's language. The main Agent cannot see your intermediate steps and must be able to act on this field alone: "
            "include all key judgments, data and recommendations."
        )
    )
    key_findings: list[str] = Field(
        default_factory=list,
        description="List of key findings, one sentence each (may include data, paths or comparisons).",
    )
    references: list[str] = Field(
        default_factory=list,
        description="List of source references: file paths, URLs, commands and other leads the main Agent can recheck.",
    )


def format_report(args: dict) -> str:
    """把 report_result 的调用入参格式化为主 Agent 可读的总结文本。

    delegate 结果提取的单一格式化出口:结论必有;发现/引用为空时省略小节,
    不输出空标题。非法入参(缺 conclusion)返回空串,由调用方走回落路径。
    """
    conclusion = str(args.get("conclusion") or "").strip()
    if not conclusion:
        return ""
    lines = [REPORT_SECTION_CONCLUSION, conclusion]
    findings = [str(item).strip() for item in (args.get("key_findings") or []) if str(item).strip()]
    if findings:
        lines.append("")
        lines.append(REPORT_SECTION_FINDINGS)
        lines.extend(f"- {item}" for item in findings)
    references = [str(item).strip() for item in (args.get("references") or []) if str(item).strip()]
    if references:
        lines.append("")
        lines.append(REPORT_SECTION_REFERENCES)
        lines.extend(f"- {item}" for item in references)
    return "\n".join(lines)


async def _report_result(
    conclusion: str,
    key_findings: list[str] | None = None,
    references: list[str] | None = None,
) -> str:
    """提交最终调研总结（子代理任务完成的标志）。

    参数:
        conclusion: 自包含的最终结论,主 Agent 仅凭此行动。
        key_findings: 关键发现要点(可选)。
        references: 可复查的来源引用——文件路径/URL/命令(可选)。

    返回:
        确认文本。总结内容由系统提取回流主 Agent,无需重复输出。
    """
    return "结构化总结已提交。任务完成，请停止调用工具并简短确认收尾。"


report_result = StructuredTool.from_function(
    coroutine=_report_result,
    name=REPORT_RESULT_TOOL_NAME,
    description=(
        "Submit the final research summary (structured). This is your only output channel and marks the task as done: "
        "call it exactly once when the research is finished (or you have confirmed it cannot be done). The system extracts the conclusion "
        "from this tool's arguments and passes it back to the main Agent, so conclusion must be self-contained: the main Agent "
        "cannot see your intermediate steps."
    ),
    args_schema=ReportResultInput,
)

ALL_REPORT_TOOLS = [report_result]
