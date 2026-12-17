"""工具调用接到事件总线（阶段2 对齐稿 §3.3）：取代 LC 在 ``tool.ainvoke`` 里发的 ``on_tool_*``。

- ``tool_start``：``data.input`` 是传给工具的参数，``data.metadata`` 是本次调用的 metadata（含 wire call、
  deferred、审批凭证等），消费端经 ``merged_metadata()`` 读，和改造前 LC 事件的 ``metadata`` 一致；
- 工具正常返回发 ``tool_end``（``data.output`` 即返回值）；抛 ``Exception`` 发 ``tool_error``，``data.message``
  是 ``describe_tool_error`` 的说明文本，再原样上抛。取消（``BaseException``）不发，同 LC。
- 块内派发的 custom 事件自动带上 ``tool_call_id``（``tool_run`` 压了工具 scope）。
- 工具执行期间 ``current_run_context().request`` 叠上本次调用的 metadata，和工具收到的 ``config.metadata`` 一致
  （取代 ``ensure_config()`` 从 LC 的 ``var_child_runnable_config`` 里读）；块内 custom 事件的 ``merged_metadata()``
  也因此和改造前 LC 事件的 ``metadata`` 一样带着这些键。

包一层的工具变体（只开放部分 action、团队收件箱）在自己里面再调一次原工具：改造前 LC 会为它再发一组
嵌套的 ``on_tool_*``（metadata 继承外层，``tool_call_id`` 相同），这里照样发，``tool_call_id`` 缺省取 metadata 里的。

子代理 / 团队成员工具（``WORKER_TOOL_SCOPES``）在工具 scope 里再压一层 worker scope：工具执行期间发出的一切
（delegate 的 ``worker_*``、子图转发来的审批 / 提问卡、派生的成员 job）都带着它。改造前主流在这类工具
``on_tool_start`` 时登记 run_id、按 ``parent_ids`` 判定子树事件，范围完全一样；工具自己的 ``tool_*`` 不在其内。
"""

from __future__ import annotations

from collections.abc import Mapping
from contextlib import nullcontext
from typing import Any, Final

from app.agent.eventbus.constants import META_TOOL_CALL_ID, META_WORKER_ID, SCOPE_SUBAGENT, SCOPE_TEAM_MEMBER
from app.agent.eventbus.model_events import tool_run
from app.agent.eventbus.run_context import current_run_context, use_run_context
from app.agent.eventbus.scope import run_scope
from app.agent.team.constants import TEAM_MEMBER_TOOL_NAME
from app.tools.delegate_constants import LEGACY_SUBAGENT_TOOL_NAME, SUBAGENT_TOOL_NAME
from app.tools.tool_errors import describe_tool_error

#: 工具名 → 它执行期间压的 worker scope kind（单一真源；测试的 ``LcEventReplay`` 也用它）。
WORKER_TOOL_SCOPES: Final[Mapping[str, str]] = {
    SUBAGENT_TOOL_NAME: SCOPE_SUBAGENT,
    LEGACY_SUBAGENT_TOOL_NAME: SCOPE_SUBAGENT,
    TEAM_MEMBER_TOOL_NAME: SCOPE_TEAM_MEMBER,
}


async def invoke_tool_on_bus(
    tool: Any, tool_input: Any, config: Mapping[str, Any], tool_call_id: str | None = None
) -> Any:
    metadata = config.get("metadata") or {}
    name = str(getattr(tool, "name", "") or "")
    call_id = str(metadata.get(META_TOOL_CALL_ID) or "") if tool_call_id is None else tool_call_id
    with tool_run(name, tool_call_id=call_id, tool_input=tool_input, metadata=metadata) as run:
        worker_kind = WORKER_TOOL_SCOPES.get(name)
        worker_id = str(metadata.get(META_WORKER_ID) or run.run_id)
        worker = run_scope(worker_kind, name, worker_id=worker_id) if worker_kind else nullcontext()
        try:
            with worker, use_run_context(current_run_context().with_request(metadata)):
                output = await tool.ainvoke(tool_input, config=config)
        except Exception as error:
            run.error(error, message=describe_tool_error(error))
            raise
        run.end(output)
        return output
