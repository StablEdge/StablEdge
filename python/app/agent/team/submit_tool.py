"""``submit_task``：成员交付这张卡片，打勾表示「我认为已按要求完成」。

取代成员工具面里的 ``report_result``（共享的 ``report_result`` 不动）。交付内容取最后一次调用的入参；
成员没调就收尾，按没打勾处理，由负责人去问原因。交付时可以附一条心得，验收通过后记成这个角色的经验。
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from app.agent.team.ask_lead import this_run
from app.agent.team.constants import SUBMIT_TASK_TOOL_NAME, TASK_SUMMARY_CHARS
from app.primitives.tools import StructuredTool


class _Lesson(BaseModel):
    title: str = Field(description="一句话的要点，例如「改登录代码要连带跑 auth 集成测试」")
    detail: str = Field(default="", description="为什么、怎么做；写下次做同类任务的人用得上的具体信息")
    keywords: list[str] = Field(default_factory=list, description="2~5 个关键词，用于以后派到同类任务时找到这条")


class _SubmitInput(BaseModel):
    done: bool = Field(description="是否已经按要求完成。没做完、做不了、只做了一部分都填 false，并在 summary 里说明")
    summary: str = Field(description="交付说明：做了什么、结论是什么、没做完的卡在哪里。负责人只看这段来验收")
    files: list[str] = Field(default_factory=list, description="这次产出或修改的文件路径")
    lesson: _Lesson | None = Field(
        default=None,
        description=(
            "可选的心得：这次踩了什么坑、被打回或要求改过什么、下次做同类任务要注意什么。"
            "一次就顺利完成、没什么可记的就不填。验收通过后会记成你这个角色的经验。"
        ),
    )


async def _submit(done: bool, summary: str, files: list[str] | None = None, lesson: Any = None) -> str:
    return "已交付给负责人验收。现在停止调用工具，简短确认即可。"


submit_task = StructuredTool.from_function(
    coroutine=_submit,
    name=SUBMIT_TASK_TOOL_NAME,
    description=(
        "交付这次的任务，这是任务结束的标志，最后必须调用一次。done=true 表示你确认已按要求完成，"
        "负责人会验收；没完成就填 false 并说明原因。summary 要自包含，负责人看不到你的过程。"
    ),
    args_schema=_SubmitInput,
)


def lesson_of(raw: Any) -> dict[str, Any] | None:
    """心得的标题为空时当作没写。"""
    if not isinstance(raw, dict):
        return None
    title = str(raw.get("title") or "").strip()
    if not title:
        return None
    keywords = [str(item).strip() for item in raw.get("keywords") or [] if str(item).strip()]
    return {"title": title, "detail": str(raw.get("detail") or "").strip(), "keywords": keywords}


def submission(messages: list[Any]) -> dict[str, Any] | None:
    """成员这一轮最后一次交付的入参；没交付时为 None。"""
    for message in reversed(this_run(messages)):
        for call in reversed(getattr(message, "tool_calls", None) or []):
            if call.get("name") != SUBMIT_TASK_TOOL_NAME:
                continue
            args = call.get("args") or {}
            files = [str(item).strip() for item in args.get("files") or [] if str(item).strip()]
            return {
                "ticked": bool(args.get("done")),
                "summary": str(args.get("summary") or "").strip()[:TASK_SUMMARY_CHARS],
                "files": files,
                "lesson": lesson_of(args.get("lesson")),
            }
    return None
