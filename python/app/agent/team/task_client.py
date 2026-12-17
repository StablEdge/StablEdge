"""任务卡片的宿主网关（``/secure/team/task``）与给负责人看的卡片摘要。

卡片按 thread 定位，状态只经这里推进；界面从宿主命令只读。
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping
from typing import Any

from app.agent.team.constants import TEAM_TASK_ROUTE
from app.config import config
from app.security_proxy.compat import loopback_client

logger = logging.getLogger(__name__)

#: 宿主错误码嵌在网关错误信息里（``Conflict: TEAM_TASK_STATE: …``）。
_CODE = re.compile(r"\bTEAM_[A-Z_]+\b")

#: 卡片状态的中文名，写进给负责人的摘要。
STATUS_LABELS = {
    "todo": "等你回复",
    "running": "执行中",
    "review": "待验收",
    "accepted": "已验收",
    "rejected": "未通过",
    "interrupted": "已中断",
}


class TeamTaskError(RuntimeError):
    """宿主拒绝了这次操作；``code`` 是宿主错误码（如 ``TEAM_TASK_STATE``）。"""

    def __init__(self, text: str) -> None:
        super().__init__(text)
        found = _CODE.search(text)
        self.code = found.group(0) if found else ""


async def call_team_task(thread_id: str, action: str, **fields: Any) -> dict[str, Any]:
    body = {"thread_id": thread_id, "action": action, **fields}
    async with loopback_client() as client:
        resp = await client.post(f"{config.rust_security_url.rstrip('/')}{TEAM_TASK_ROUTE}", json=body, timeout=15.0)
    if resp.is_error:
        raise TeamTaskError(_error_text(resp))
    data = resp.json()
    return dict(data) if isinstance(data, dict) else {}


def _error_text(resp: Any) -> str:
    try:
        data = resp.json()
    except ValueError:
        return resp.text.strip() or f"HTTP {resp.status_code}"
    if isinstance(data, dict):
        error = data.get("error")
        message = error.get("message") if isinstance(error, dict) else error or data.get("message")
        if message:
            return str(message)
    return resp.text.strip() or f"HTTP {resp.status_code}"


async def record_quietly(thread_id: str, action: str, **fields: Any) -> dict[str, Any] | None:
    """记步骤、记中断这类不影响主流程的更新：失败只记日志。"""
    try:
        return await call_team_task(thread_id, action, **fields)
    except Exception as error:
        logger.warning("team task %s failed: %s", action, error)
        return None


def card_line(task: Mapping[str, Any], names: Mapping[str, str]) -> dict[str, Any]:
    member = str(task.get("memberId") or "")
    return {
        "task_id": task.get("id"),
        "member": member,
        "name": names.get(member, member),
        "title": task.get("title"),
        "status": STATUS_LABELS.get(str(task.get("status")), str(task.get("status"))),
        "attempt": task.get("attempt"),
    }


def unreviewed(tasks: list[Mapping[str, Any]], names: Mapping[str, str]) -> list[dict[str, Any]]:
    """还没验收通过的卡片（执行中的除外，它们在 ``running`` 里单独列）。"""
    return [card_line(task, names) for task in tasks if task.get("status") not in ("accepted", "running")]


def member_names(team: Mapping[str, Any]) -> dict[str, str]:
    return {str(m.get("id")): str(m.get("name") or m.get("id")) for m in team.get("members") or []}


async def open_cards(thread_id: str, team: Mapping[str, Any]) -> list[dict[str, Any]]:
    data = await record_quietly(thread_id, "list")
    return unreviewed(list((data or {}).get("tasks") or []), member_names(team))


def pending_note(cards: list[Mapping[str, Any]]) -> str:
    if not cards:
        return ""
    return (
        f"还有 {len(cards)} 张卡片没验收通过。全部验收（或确实无法完成、已向用户说明原因）之后再回复用户；"
        "待验收的用 team_task 验收，未通过、已中断、等你回复的用 team_member 带上 task_id 接着派。"
    )
