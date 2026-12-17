"""同事空闲时回答提问：用他自己的持久实例跑一小段，只回答这个问题，不开卡片、不在群里出成员气泡。

这段时间他算在忙（负责人这时派活给他会被告知正忙）；问答记进他的历史，下次接活时记得自己答过什么。
这一小段只有干活的工具，不能交付、不能问负责人，也不能再去问别的同事。
"""

from __future__ import annotations

import dataclasses
import uuid
from typing import Any

from app.agent.subagent_store import SubagentStore
from app.agent.team.member_run import (
    commit_member,
    final_text,
    prepare_member,
    release_member,
    run_graph,
    working_tools,
)
from app.agent.team.team_runs import MemberJob, TeamRun
from app.primitives.config import RunnableConfig
from app.primitives.tools import BaseTool


def consult_task(asker_name: str, question: str) -> str:
    return (
        f"## 同事提问\n同事「{asker_name}」在做他的任务时问你：\n{question}\n\n"
        "这次不是派活，不用交付：只回答这个问题，需要时可以先用工具查一下。"
        "把回答直接写在最后的回复里，简短、有依据。"
    )


async def answer_idle(
    run: TeamRun,
    target: dict[str, Any],
    question: str,
    asker_name: str,
    *,
    store: SubagentStore,
    engine: Any,
    base_tools: list[BaseTool],
    skill_registry: Any,
    team: dict[str, Any],
    config: RunnableConfig,
) -> str:
    target_id = str(target["id"])
    if target_id in run.jobs:
        raise RuntimeError(f"{target.get('name')}刚接了别的活")
    worker_id = f"consult-{uuid.uuid4().hex}"
    job = MemberJob(
        member_id=target_id,
        name=str(target.get("name") or ""),
        task_id="",
        worker_id=worker_id,
        doing=f"回答{asker_name}的问题",
        answering=True,
    )
    run.jobs[target_id] = job
    try:
        launch = await prepare_member(
            store,
            spec=target,
            team=team,
            config=config,
            parent_thread_id=run.thread_id,
            worker_id=worker_id,
            task=consult_task(asker_name, question),
        )
        launch = dataclasses.replace(launch, quiet=True)
        try:
            result = await run_graph(
                launch, engine, working_tools(base_tools, target, job, run.thread_id), skill_registry
            )
            answer = final_text(result)
            await commit_member(store, launch, result, answer)
        except BaseException:
            await release_member(store, launch)
            raise
        return answer
    finally:
        if run.jobs.get(target_id) is job:
            run.jobs.pop(target_id, None)
