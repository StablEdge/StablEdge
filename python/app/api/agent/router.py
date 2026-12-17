"""聚合 agent 域的所有子 router。

`deps.register_reload_hooks()` 显式调用一次，把
`_invalidate_graph` 注册到 skill registry reload 通道。这是 skill
registry 热更新的 invalidate 钩子，**不能省**——之前依赖 `from . import deps`
的 import 副作用做注册，需要 `# noqa: F401` 哄住 linter，PR3/C4 改为显式
函数调用以彻底消除歧义。
"""

from __future__ import annotations

from fastapi import APIRouter

from app.agent.team.inbox_route import router as team_router

from . import (
    deps,
    flow_llm_routes,
    harness_routes,
    hitl_routes,
    issue_intake_routes,
    midround_routes,
    steer_routes,
    stream_routes,
    thread_routes,
    thread_title_routes,
    worker_routes,
)

deps.register_reload_hooks()

router = APIRouter()
router.include_router(stream_routes.router)
router.include_router(thread_title_routes.router)
router.include_router(issue_intake_routes.router)
router.include_router(flow_llm_routes.router)
router.include_router(thread_routes.router)
router.include_router(harness_routes.router)
router.include_router(hitl_routes.router)
router.include_router(worker_routes.router)
router.include_router(steer_routes.router)
router.include_router(midround_routes.router)
router.include_router(team_router)
