"""成员持久实例及其隐藏线程的稳定标识；不随本次任务、模型或规则变化。"""

from __future__ import annotations

import hashlib

from app.agent.team.constants import MEMBER_INSTANCE_PREFIX
from app.tools.delegate_contracts import SUBAGENT_THREAD_PREFIX


def member_instance_id(member_id: str) -> str:
    return f"{MEMBER_INSTANCE_PREFIX}{member_id}"


def member_thread_id(parent_thread_id: str, member_id: str) -> str:
    """成员在这条对话里的隐藏线程 id：同一对话同一成员恒定。"""
    digest = hashlib.sha256(f"{parent_thread_id}\0team\0{member_id}".encode()).hexdigest()[:24]
    return f"{SUBAGENT_THREAD_PREFIX}team-{digest}"
