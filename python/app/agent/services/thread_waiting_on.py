"""按 thread_id 列出本进程里「正在等谁」的明细：``conversation(action="status")`` 的 ``waiting_on``（0.4.6）。

与 ``thread_runtime_state`` 的计数同一来源、同一口径（子代理按 worker_id 取并集并剔掉后台等待；卡片按显示所在的
对话归属，子代理的卡算父对话），只多给每项的摘要与开始时间。只读快照，不 await、不加锁。

``peer_replies``（已发出、还没收到回复的跨对话消息）在宿主库里，由 ``conversation_status`` 合并进来。
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from app.agent.services.thread_runtime_constants import (
    FIELD_APPROVAL,
    FIELD_ASK_USER,
    FIELD_BACKGROUND,
    FIELD_SUBAGENTS,
)
from app.agent.services.thread_runtime_state import NON_SUBAGENT_TASK_KINDS
from app.agent.services.tool_permissions import permission_manager
from app.tools import delegate_background as bg
from app.tools.ask_user_pending import pending_cards
from app.tools.delegate_cancel import running_workers

#: 提问卡摘要取第一个问题的前多少个字符。
ASK_USER_SUMMARY_CHARS = 80
#: 确认卡摘要取工具参数里的这个键（terminal 等工具要求模型写的动作说明）。
APPROVAL_SUMMARY_KEY = "action_name"
#: 后台等待明细只列这两类；子代理另列，sleep 唤醒不算等待。
_BACKGROUND_KINDS: tuple[str, ...] = (bg.KIND_TERMINAL, bg.KIND_CI)

#: 明细条目的键。
ITEM_SUMMARY = "summary"
ITEM_SINCE = "since"
ITEM_TOOL = "tool"
ITEM_WORKER_ID = "worker_id"
ITEM_NAME = "name"
ITEM_TITLE = "title"
ITEM_STARTED_AT = "started_at"
ITEM_WAITING_FOR = "waiting_for"
ITEM_KIND = "kind"
ITEM_TARGET = "target"
_QUESTION_TEXT = "question"


def _iso(epoch_seconds: float) -> str:
    return datetime.fromtimestamp(epoch_seconds, tz=UTC).isoformat(timespec="milliseconds")


def _ask_user_items(thread_id: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for card in pending_cards(thread_id):
        first = card.questions[0] if card.questions else {}
        question = str(first.get(_QUESTION_TEXT) or "").strip()
        items.append({ITEM_SUMMARY: question[:ASK_USER_SUMMARY_CHARS], ITEM_SINCE: _iso(card.created_at)})
    return items


def _approval_items(thread_id: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for card in permission_manager.pending_cards(thread_id):
        item: dict[str, Any] = {ITEM_TOOL: card.tool_name, ITEM_SINCE: _iso(card.created_at)}
        summary = str(card.tool_input.get(APPROVAL_SUMMARY_KEY) or "").strip()
        if summary:
            item[ITEM_SUMMARY] = summary
        items.append(item)
    return items


def _job_item(job: bg.BackgroundJob) -> dict[str, Any]:
    item: dict[str, Any] = {
        ITEM_WORKER_ID: job.worker_id,
        ITEM_NAME: job.name,
        ITEM_TITLE: job.title,
        ITEM_STARTED_AT: _iso(job.started_at),
    }
    if job.waiting_for:
        item[ITEM_WAITING_FOR] = job.waiting_for
    return item


def _subagent_items(thread_id: str, jobs: list[bg.BackgroundJob]) -> list[dict[str, Any]]:
    """后台登记的子代理带名称、标题与开始时间；只在运行表里的（前台等结论的）只有 worker_id。"""
    waits = {job.worker_id for job in jobs if job.kind in NON_SUBAGENT_TASK_KINDS}
    background = {job.worker_id: job for job in jobs if job.kind == bg.KIND_SUBAGENT}
    items = [_job_item(job) for job in background.values()]
    for worker_id in running_workers(thread_id):
        if worker_id not in waits and worker_id not in background:
            items.append({ITEM_WORKER_ID: worker_id})
    return items


def _background_items(jobs: list[bg.BackgroundJob]) -> list[dict[str, Any]]:
    return [
        {ITEM_KIND: job.kind, ITEM_TARGET: job.shell_id, ITEM_STARTED_AT: _iso(job.started_at)}
        for job in jobs
        if job.kind in _BACKGROUND_KINDS
    ]


def thread_waiting_on(thread_id: str) -> dict[str, list[dict[str, Any]]]:
    """纯查询：该对话此刻在等的提问卡、确认卡、子代理与后台等待；空的分组不输出。"""
    jobs = [job for job in bg.jobs_of(thread_id) if job.status == bg.STATUS_RUNNING]
    groups = {
        FIELD_ASK_USER: _ask_user_items(thread_id),
        FIELD_APPROVAL: _approval_items(thread_id),
        FIELD_SUBAGENTS: _subagent_items(thread_id, jobs),
        FIELD_BACKGROUND: _background_items(jobs),
    }
    return {key: items for key, items in groups.items() if items}
