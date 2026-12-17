"""用户直接和子代理对话后，给主 Agent 下一轮的同步提示（方案 §2.3）。

用户在子代理标签页里续聊不唤醒主 Agent；每轮结束记一笔，主 Agent 下一次开轮时由
``invocation`` 取走，写进那条用户消息 foot 的 ``subagent_user_dialog``。只在内存，取走即清空。
"""

from __future__ import annotations

from dataclasses import dataclass

from app.agent.subagent_runtime.constants import USER_DIALOG_ANSWER_CHARS

HEADER = (
    "The user talked to subagents directly in their tabs "
    "(you were not involved; below is the latest status synced to you):"
)
FOOTER = (
    'For details, read the report or follow up with subagent_tool(action="message"). '
    "Do not treat these conclusions as something the user just said."
)


@dataclass
class _Note:
    name: str
    title: str
    worker_id: str
    rounds: int
    answer: str
    report_path: str


_notes: dict[str, dict[str, _Note]] = {}


def record(
    parent_thread_id: str,
    instance_thread_id: str,
    *,
    name: str,
    title: str,
    worker_id: str,
    answer: str,
    report_path: str = "",
) -> None:
    """记一轮用户直连对话；同一子代理多轮只保留最新结论并累计轮数。"""
    notes = _notes.setdefault(parent_thread_id, {})
    previous = notes.get(instance_thread_id)
    notes[instance_thread_id] = _Note(
        name=name,
        title=title,
        worker_id=worker_id,
        rounds=(previous.rounds if previous else 0) + 1,
        answer=answer[:USER_DIALOG_ANSWER_CHARS],
        report_path=report_path or (previous.report_path if previous else ""),
    )


def drain(parent_thread_id: str) -> str:
    """取走本对话积攒的同步提示；没有时返回空串（foot 不写这个键）。"""
    notes = _notes.pop(parent_thread_id, None)
    if not notes:
        return ""
    lines = [HEADER]
    for note in notes.values():
        report = f" (report: {note.report_path})" if note.report_path else ""
        lines.append(
            f'- {note.name} "{note.title}" worker_id: {note.worker_id}, rounds: {note.rounds}, '
            f"latest conclusion: {note.answer}{report}"
        )
    lines.append(FOOTER)
    return "\n".join(lines)


def reset_for_tests() -> None:
    _notes.clear()
