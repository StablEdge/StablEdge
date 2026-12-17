"""编好的图（``builder.compile()`` 的返回值，阶段2 接口 I4）。

``AgentGraph.arun`` 直接跑 engine，返回最终 state；执行器事件交给 ``event_sink``，节点里的当前节点经
``node_frame.current_node_frame`` 读。生产路径不直接调 ``arun``，一律经事件总线（``eventbus.graph_run`` 的
``open_graph_run`` / ``run_inline``）驱动主流、子代理、团队成员、fork。
"""

from __future__ import annotations

from typing import Any

from app.agent.runtime.engine import GraphProgram, RunTracer, new_run_id, run_graph
from app.agent.runtime.events import RunEventSink


class AgentGraph:
    def __init__(self, program: GraphProgram, *, event_sink: RunEventSink | None = None) -> None:
        self.program = program
        self._event_sink = event_sink

    @property
    def node_names(self) -> tuple[str, ...]:
        return self.program.node_names

    async def arun(
        self,
        graph_input: Any,
        *,
        recursion_limit: int,
        event_sink: RunEventSink | None = None,
        thread_id: str | None = None,
        run_id: str | None = None,
        tracer: RunTracer | None = None,
    ) -> dict[str, Any]:
        """跑一遍图，返回最终 state（新 dict）。异常原样上抛，``CancelledError`` 不吞。

        ``event_sink`` 缺省用构造时给的；``run_id`` 缺省新生成（即根 ``RunEvent`` 与 ``NodeFrame.root_run_id``）。
        ``tracer`` 缺省是引擎自带的纯调用（已做 B2 隔离）；阶段2 过渡期用它给签名带 config 的节点注入纯 dict config。
        """
        return await run_graph(
            self.program,
            graph_input,
            run_id=run_id or new_run_id(),
            recursion_limit=recursion_limit,
            thread_id=thread_id,
            event_sink=event_sink or self._event_sink,
            tracer=tracer,
        )
