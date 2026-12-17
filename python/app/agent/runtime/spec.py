"""图拓扑 ``se.graph_spec/1``（纯数据，可 JSON 往返；对齐稿 §3.1、§3.2）。

节点函数、路由函数不在这里，spec 只记名字；函数表由 ``engine.GraphProgram`` 另外持有。
所以 spec 本身可以序列化，以后 Rust 执行器直接吃同一份 JSON。

约束（编译期由 ``GraphSpec.validate`` 检查，违反抛 ``AgentGraphBuildError``）：

- 只支持串行图：每个源（含 ``START``）恰好一条出边，普通边或条件边二选一；
- 条件边必须给出「路由键 → 目标」映射，目标是已登记节点或 ``END``；
- 从 ``START`` 出发能到达 ``END``。
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from typing import Any, Final

from app.agent.runtime.constants import END, SCHEMA_GRAPH_SPEC, START
from app.agent.runtime.errors import AgentGraphBuildError


@dataclass(frozen=True, slots=True)
class EdgeSpec:
    """一条出边。普通边只有 ``target``；条件边有 ``router``（路由函数名）和 ``mapping``。"""

    source: str
    target: str | None = None
    router: str | None = None
    #: 路由键 → 目标，保持登记顺序（JSON 输出顺序与之相同）。
    mapping: tuple[tuple[str, str], ...] = ()

    @property
    def conditional(self) -> bool:
        return self.router is not None

    def targets(self) -> tuple[str, ...]:
        if self.target is not None:
            return (self.target,)
        return tuple(dict.fromkeys(dest for _, dest in self.mapping))

    def resolve(self, key: Any) -> str:
        """按路由返回值取目标。语义同 langgraph ``BranchSpec._finish``：映射外的键抛 ``KeyError``。"""
        if isinstance(key, (list, tuple)):
            raise AgentGraphBuildError(f"条件边 {self.source!r} 的路由一次返回了多个目标，串行执行器不支持")
        return dict(self.mapping)[key]

    def to_json(self) -> dict[str, Any]:
        if self.target is not None:
            return {"from": self.source, "to": self.target}
        return {"from": self.source, "router": self.router, "map": dict(self.mapping)}

    @classmethod
    def from_json(cls, payload: Mapping[str, Any]) -> EdgeSpec:
        source = str(payload["from"])
        if "to" in payload:
            return cls(source=source, target=str(payload["to"]))
        mapping = tuple((str(k), str(v)) for k, v in dict(payload["map"]).items())
        return cls(source=source, router=str(payload["router"]), mapping=mapping)


@dataclass(frozen=True, slots=True)
class GraphSpec:
    graph_id: str
    nodes: tuple[str, ...]
    edges: tuple[EdgeSpec, ...]

    def edge_from(self, source: str) -> EdgeSpec:
        for edge in self.edges:
            if edge.source == source:
                return edge
        raise AgentGraphBuildError(f"节点 {source!r} 没有出边")

    def to_json(self) -> dict[str, Any]:
        return {
            "schema": SCHEMA_GRAPH_SPEC,
            "graph_id": self.graph_id,
            "nodes": list(self.nodes),
            "edges": [edge.to_json() for edge in self.edges],
        }

    @classmethod
    def from_json(cls, payload: Mapping[str, Any]) -> GraphSpec:
        schema = payload.get("schema")
        if schema != SCHEMA_GRAPH_SPEC:
            raise AgentGraphBuildError(f"不认识的图格式 {schema!r}，期望 {SCHEMA_GRAPH_SPEC!r}")
        spec = cls(
            graph_id=str(payload["graph_id"]),
            nodes=tuple(str(n) for n in payload["nodes"]),
            edges=tuple(EdgeSpec.from_json(e) for e in payload["edges"]),
        )
        spec.validate()
        return spec

    def validate(self) -> None:
        known = set(self.nodes)
        if len(known) != len(self.nodes):
            raise AgentGraphBuildError(f"图 {self.graph_id!r} 有重名节点")
        sources: set[str] = set()
        for edge in self.edges:
            _check_edge(edge, known)
            if edge.source in sources:
                raise AgentGraphBuildError(f"{edge.source!r} 有多条出边；串行执行器每个源只允许一条")
            sources.add(edge.source)
        if START not in sources:
            raise AgentGraphBuildError(_NO_ENTRYPOINT)
        missing = [node for node in self.nodes if node not in sources]
        if missing:
            raise AgentGraphBuildError(f"节点 {missing} 没有出边")
        if END not in set(self._reachable()):
            raise AgentGraphBuildError(f"图 {self.graph_id!r} 从 START 出发到不了 END")

    def _reachable(self) -> Iterator[str]:
        seen: set[str] = set()
        pending = [START]
        while pending:
            current = pending.pop()
            if current in seen:
                continue
            seen.add(current)
            yield current
            if current != END:
                pending.extend(self.edge_from(current).targets())


_NO_ENTRYPOINT: Final = "Graph must have an entrypoint: add at least one edge from START to another node"


def _check_edge(edge: EdgeSpec, known: set[str]) -> None:
    if edge.source != START and edge.source not in known:
        raise AgentGraphBuildError(f"Found edge starting at unknown node '{edge.source}'")
    if (edge.target is None) == (edge.router is None):
        raise AgentGraphBuildError(f"{edge.source!r} 的出边必须是普通边或条件边之一")
    if edge.router is not None and not edge.mapping:
        raise AgentGraphBuildError(f"条件边 {edge.source!r} 必须给出路由键到目标的映射")
    for dest in edge.targets():
        if dest != END and dest not in known:
            raise AgentGraphBuildError(f"Found edge ending at unknown node `{dest}`")
