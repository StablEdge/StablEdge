"""办公室换项目后给负责人和成员的一次性说明。

宿主每轮在团队快照里带上 ``workspace_epoch``（换过几次）和 ``workspace_changed``（负责人还没听说过
最新一次）。负责人只在切换后的第一轮看到说明；成员把见过的次数记在自己实例的 ``routing`` 里，
下次被派活时次数变了才看到说明，从没干过活的成员不需要。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

ROUTING_KEY = "workspace_epoch"

LEAD_NOTE = (
    "## 项目已切换\n"
    "用户刚把这间办公室换到了另一个项目（见下方作用域）。之前在旧项目里读到或产出的文件结果不再作为依据；"
    "需要时让成员在新项目里重新读取或重做，派活时把这一点写进任务。"
)
MEMBER_NOTE = (
    "## 项目已切换\n"
    "办公室在你上次干活之后换了项目。之前在旧项目里读到或产出的文件结果不再作为依据，需要时在新项目里重新读取。"
)


def workspace_epoch(team: Mapping[str, Any]) -> int:
    try:
        return max(0, int(team.get(ROUTING_KEY) or 0))
    except (TypeError, ValueError):
        return 0


def lead_note(team: Mapping[str, Any] | None) -> str:
    return LEAD_NOTE if team is not None and team.get("workspace_changed") else ""


def member_note(team: Mapping[str, Any], routing: Mapping[str, Any], has_history: bool) -> str:
    """成员干过活、且上次见到的切换次数比现在少时给说明。"""
    if not has_history:
        return ""
    return MEMBER_NOTE if workspace_epoch(team) > workspace_epoch(routing) else ""
