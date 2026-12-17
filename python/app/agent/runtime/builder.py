"""``AgentGraphBuilder``：构图接口与 ``StateGraph`` 同名同参（对齐稿 §3.3）。

构图代码从 ``StateGraph`` 迁过来时只换了构造，``add_node`` / ``add_edge`` / ``add_conditional_edges`` /
``compile`` 的调用没有改。``compile()`` 返回 ``AgentGraph``，经事件总线（``eventbus.graph_run``）跑。

只支持项目实际用到的子集：节点是普通函数（同步或异步），每个源一条出边，条件边必须给映射。
超出子集（并行扇出、``Send``、``Command``、子图节点、中断）在构图时直接报错，不静默降级。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, Final, Self

from app.agent.runtime.compiled import AgentGraph
from app.agent.runtime.constants import END, GRAPH_ID_FORK, GRAPH_ID_PRIMARY, START
from app.agent.runtime.engine import GraphProgram, NodeFn, RouterFn
from app.agent.runtime.errors import AgentGraphBuildError
from app.agent.runtime.schema import StateSchema
from app.agent.runtime.spec import EdgeSpec, GraphSpec

#: 节点名里不允许的字符（沿用 langgraph 的限制：它们在事件和检查点里用作命名空间分隔符）。
_RESERVED_NODE_CHARS: Final = ("|", ":")
#: 路由函数没有可用名字（如 lambda）时的名字，同 langgraph ``BranchSpec``。
_DEFAULT_ROUTER_NAME: Final = "condition"
_LAMBDA_NAME: Final = "<lambda>"
_RESERVED_CHAR_MESSAGE: Final = "'{character}' is a reserved character and is not allowed in the node names."


def graph_id_for(*, primary: bool, pipeline: str | None) -> str:
    """主图 / 带 prompt 管线的子图（用管线名）/ 其余是 fork skill 子图。只用于事件和日志。"""
    if primary:
        return GRAPH_ID_PRIMARY
    return pipeline or GRAPH_ID_FORK


def _router_name(router: RouterFn) -> str:
    name = getattr(router, "__name__", "")
    return name if name and name != _LAMBDA_NAME else _DEFAULT_ROUTER_NAME


def _normalize_map(path_map: Mapping[str, str] | Sequence[str]) -> tuple[tuple[str, str], ...]:
    if isinstance(path_map, Mapping):
        return tuple((str(key), str(dest)) for key, dest in path_map.items())
    return tuple((str(dest), str(dest)) for dest in path_map)


class AgentGraphBuilder:
    def __init__(self, state_schema: type, *, graph_id: str) -> None:
        self._state_schema = state_schema
        self._graph_id = graph_id
        self._nodes: dict[str, NodeFn] = {}
        self._edges: list[EdgeSpec] = []
        self._routers: dict[str, RouterFn] = {}

    @property
    def graph_id(self) -> str:
        return self._graph_id

    def add_node(self, node: str, action: NodeFn) -> Self:
        if not isinstance(node, str) or not node:
            raise AgentGraphBuildError("节点名必须是非空字符串")
        if node in (START, END):
            raise AgentGraphBuildError(f"Node `{node}` is reserved.")
        for character in _RESERVED_NODE_CHARS:
            if character in node:
                raise AgentGraphBuildError(_RESERVED_CHAR_MESSAGE.format(character=character))
        if node in self._nodes:
            raise AgentGraphBuildError(f"Node `{node}` already present.")
        if not callable(action):
            raise AgentGraphBuildError(f"节点 {node!r} 的实现必须是函数")
        self._nodes[node] = action
        return self

    def add_edge(self, start_key: str, end_key: str) -> Self:
        if not isinstance(start_key, str):
            raise AgentGraphBuildError("串行执行器不支持多源汇合边")
        if start_key == END:
            raise AgentGraphBuildError("END cannot be a start node")
        if end_key == START:
            raise AgentGraphBuildError("START cannot be an end node")
        self._edges.append(EdgeSpec(source=start_key, target=end_key))
        return self

    def add_conditional_edges(
        self,
        source: str,
        path: RouterFn,
        path_map: Mapping[str, str] | Sequence[str] | None = None,
    ) -> Self:
        if not callable(path):
            raise AgentGraphBuildError(f"条件边 {source!r} 的路由必须是函数")
        if path_map is None:
            raise AgentGraphBuildError(f"条件边 {source!r} 必须给出路由键到目标的映射")
        name = _router_name(path)
        self._edges.append(EdgeSpec(source=source, router=name, mapping=_normalize_map(path_map)))
        self._routers[source] = path
        return self

    def build(self) -> GraphProgram:
        """校验并产出 ``GraphProgram``；不合法抛 ``AgentGraphBuildError``。"""
        spec = GraphSpec(graph_id=self._graph_id, nodes=tuple(self._nodes), edges=tuple(self._edges))
        spec.validate()
        return GraphProgram(
            spec=spec,
            schema=StateSchema.from_typed_dict(self._state_schema),
            nodes=dict(self._nodes),
            routers=dict(self._routers),
        )

    def compile(self, **kwargs: Any) -> AgentGraph:
        """同 ``StateGraph.compile()``；不支持 checkpointer / interrupt 等参数，传了就报错。"""
        if kwargs:
            raise AgentGraphBuildError(f"compile() 不支持参数 {sorted(kwargs)}")
        return AgentGraph(self.build())
