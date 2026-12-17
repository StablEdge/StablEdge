"""工具清单面：把"有哪些工具名可写"给到前端。

任务中心 agent 节点的工具白名单原本是手写文本框：名字写错不报错、不告警，只是那个条目
永不匹配，到点无人值守跑的时候工具被静默拒掉。这条路由让前端能把它换成勾选清单。

真源是 sidecar 实际 bind 给模型的那份工具表（``api.agent.deps.unattended_tool_surface``），
不是另抄一份常量——抄的那份会和 Python 分叉，等于把同一个 bug 挪个地方复现。

刻意**不**挂在 `/api/v1/agent` 下：那个域整体被 `codegen.dump_openapi` 排除在类型生成面
之外（SSE 面尚未收口），挂进去前端就拿不到生成类型，只能手写 wire shape——又是一份会漂
的副本。
"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.agent.services.unattended_catalog import unattended_allowlist_options
from app.api._envelope import ApiEnvelope, ApiSuccess, ok

router = APIRouter()


class UnattendedToolOption(BaseModel):
    """无人值守工具白名单里可以写的一个名字。"""

    name: str
    """写进节点 ``allowedTools`` 的字面值。"""

    tool: str
    """归属的领域工具名（前端按它分组）。"""

    effect: str
    """这个名字实际授予什么，例如 ``terminal(action='execute')``。"""

    summary: str
    """所属工具的一句话说明。"""

    baseline: str | None = None
    """哪个权限档的基线已完整包含它（``read-only`` / ``workspace-write``）；
    ``null`` = 不勾就用不上。"""


@router.get("/unattended-allowlist", response_model=ApiEnvelope(list[UnattendedToolOption]))
async def list_unattended_allowlist_options() -> ApiSuccess[list[UnattendedToolOption]]:
    from app.api.agent.deps import unattended_tool_surface

    options = unattended_allowlist_options(unattended_tool_surface())
    return ok(
        [
            UnattendedToolOption(
                name=option.name,
                tool=option.tool,
                effect=option.effect,
                summary=option.summary,
                baseline=option.baseline,
            )
            for option in options
        ]
    )
