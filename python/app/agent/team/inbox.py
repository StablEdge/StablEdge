"""给成员的工具包一层：记下当前在做的一步，把负责人的补充要求与同事的提问附在工具结果后面。

成员不用停下来：下一次模型调用就会在工具结果里看到新要求。包装只在团队装配成员工具时使用，
工具本身、agent 节点与工具执行都不改。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable, Iterable
from typing import Any

from app.agent.nodes.tool_bus import invoke_tool_on_bus
from app.agent.team.constants import REPLY_COLLEAGUE_TOOL_NAME, TASK_DOING_CHARS
from app.agent.team.task_client import record_quietly
from app.agent.team.team_runs import Consult, MemberJob
from app.primitives.config import RunnableConfig
from app.primitives.function_calling import convert_to_tool_schema
from app.primitives.tools import BaseTool, StructuredTool

#: 描述这一步时优先取的参数。
_HINT_KEYS = ("action", "path", "url", "query", "command", "file_path", "name")

#: 后台记步骤的任务，留着引用免得被回收。
_pending: set[asyncio.Task] = set()


def describe_step(tool_name: str, args: dict[str, Any]) -> str:
    hints = [str(args[key]) for key in _HINT_KEYS if isinstance(args.get(key), str | int) and str(args[key]).strip()]
    text = " ".join([tool_name, *hints])
    return text[:TASK_DOING_CHARS]


def steer_text(notes: Iterable[str]) -> str:
    lines = "\n".join(f"- {note}" for note in notes)
    return (
        f"\n\n【负责人补充要求】\n{lines}\n（以此为准，调整你正在做的事。"
        "如果这说明你一开始的做法有偏差，交付时把要注意的写进 lesson。）"
    )


def question_text(questions: Iterable[Consult]) -> str:
    lines = "\n".join(f"- [{q.id}] {q.asker_name}：{q.question}" for q in questions)
    return (
        f"\n\n【同事提问】\n{lines}\n（用 {REPLY_COLLEAGUE_TOOL_NAME} 简短回答，question_id 填方括号里的编号；"
        "答完接着做你的事。）"
    )


def _with_text(result: Any, text: str) -> Any:
    if isinstance(result, str):
        return result + text
    if isinstance(result, list):
        return [*result, {"type": "text", "text": text}]
    if isinstance(result, dict):
        return json.dumps(result, ensure_ascii=False) + text
    return None


def _record_step(thread_id: str, task_id: str, text: str) -> None:
    task = asyncio.create_task(record_quietly(thread_id, "progress", task_id=task_id, kind="tool", text=text))
    _pending.add(task)
    task.add_done_callback(_pending.discard)


def with_inbox(
    tool: BaseTool, job: MemberJob, thread_id: str, *, record: Callable[[str, str, str], None] | None = None
) -> BaseTool:
    """同名、同参数的工具变体；工具结果不是文本也不是内容块时，补充要求与提问留到下一次。

    回答同事提问的那一小段没有卡片，不记步骤。
    """
    parameters = convert_to_tool_schema(tool)["function"]["parameters"]
    record_step = record or _record_step

    async def _run(config: RunnableConfig, **kwargs: Any) -> Any:
        job.doing = describe_step(tool.name, kwargs)
        if job.task_id:
            record_step(thread_id, job.task_id, job.doing)
        result = await invoke_tool_on_bus(tool, kwargs, config)
        notes, asked = job.take_inbox(), job.take_questions()
        if not notes and not asked:
            return result
        text = (steer_text(notes) if notes else "") + (question_text(asked) if asked else "")
        merged = _with_text(result, text)
        if merged is None:
            job.inbox[:0] = notes
            for question in asked:
                question.shown = False
            return result
        return merged

    return StructuredTool.from_function(
        coroutine=_run,
        name=tool.name,
        description=tool.description,
        args_schema=parameters,
    )
