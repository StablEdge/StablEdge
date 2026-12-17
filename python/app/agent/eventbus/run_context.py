"""运行时上下文 ``se.run_context/1``（阶段2 对齐稿 §5）。

取代节点和工具层对 ``RunnableConfig`` 的三类用法：节点签名注入 ``config``、往下透传 ``config``、读
``config["metadata"]`` / ``config["configurable"]``。

- 只管「这一个图 run」：跑在哪个 thread（子代理 / 成员 / fork 各是各的）、递归上限、以及现在写进
  ``config.metadata`` 的请求级键（``request``，键名不改）。``app/runtime/context.py`` 的请求级 ContextVar
  仍是「这一轮请求」的真源，两边不存同一个值（F6）。
- 冻结数据类；子 run 用 ``child`` / ``with_request`` 派生，不原地改。
- ``from_config`` / ``to_config``：入口从 config 解析、往签名带 ``config`` 的节点注入纯 dict。0.4.6 节点和工具仍读
  config 这个普通 dict（先遣 11-30 定 B），两者保留；0.4.7「config 全面改读 RunContext」时删。
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field, replace
from typing import Any

from app.agent.eventbus.constants import META_WORKER_ID, SCHEMA_RUN_CONTEXT
from app.agent.runtime.constants import (
    CONFIG_KEY_CONFIGURABLE,
    CONFIG_KEY_METADATA,
    CONFIG_KEY_RECURSION_LIMIT,
    CONFIGURABLE_THREAD_ID,
)
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID


@dataclass(frozen=True, slots=True)
class RunContext:
    thread_id: str = ""
    parent_thread_id: str = ""
    run_id: str = ""
    graph_id: str = ""
    worker_id: str = ""
    detached: bool = False
    recursion_limit: int = 0
    request: Mapping[str, Any] = field(default_factory=dict)

    def child(self, **changes: Any) -> RunContext:
        return replace(self, **changes)

    def with_request(self, updates: Mapping[str, Any]) -> RunContext:
        """在 ``request`` 上叠加键（取代往 ``config["metadata"]`` 里写键）。"""
        return replace(self, request={**self.request, **updates})

    def owner_thread_id(self) -> str:
        """本次运行归属的会话：父会话优先（同 ``run_config.owner_thread_id``）。"""
        return self.parent_thread_id or self.thread_id

    def to_json(self) -> dict[str, Any]:
        return {
            "schema": SCHEMA_RUN_CONTEXT,
            "thread_id": self.thread_id,
            "parent_thread_id": self.parent_thread_id,
            "run_id": self.run_id,
            "graph_id": self.graph_id,
            "worker_id": self.worker_id,
            "detached": self.detached,
            "recursion_limit": self.recursion_limit,
            "request": dict(self.request),
        }

    @classmethod
    def from_json(cls, payload: Mapping[str, Any]) -> RunContext:
        request = payload.get("request")
        return cls(
            thread_id=str(payload.get("thread_id") or ""),
            parent_thread_id=str(payload.get("parent_thread_id") or ""),
            run_id=str(payload.get("run_id") or ""),
            graph_id=str(payload.get("graph_id") or ""),
            worker_id=str(payload.get("worker_id") or ""),
            detached=bool(payload.get("detached")),
            recursion_limit=int(payload.get("recursion_limit") or 0),
            request=dict(request) if isinstance(request, Mapping) else {},
        )

    @classmethod
    def from_config(cls, config: Mapping[str, Any] | None, **changes: Any) -> RunContext:
        """从 config（普通 dict）解析；``request`` 取整个 ``metadata``，``changes`` 覆盖解析结果。"""
        metadata = _section(config, CONFIG_KEY_METADATA)
        configurable = _section(config, CONFIG_KEY_CONFIGURABLE)
        limit = config.get(CONFIG_KEY_RECURSION_LIMIT) if isinstance(config, Mapping) else None
        thread_id = configurable.get(CONFIGURABLE_THREAD_ID) or metadata.get(CONFIGURABLE_THREAD_ID)
        base = cls(
            thread_id=str(thread_id or ""),
            parent_thread_id=str(metadata.get(METADATA_PARENT_THREAD_ID) or ""),
            worker_id=str(metadata.get(META_WORKER_ID) or ""),
            recursion_limit=limit if isinstance(limit, int) else 0,
            request=dict(metadata),
        )
        return replace(base, **changes) if changes else base

    def to_config(self, extra_metadata: Mapping[str, Any] | None = None) -> dict[str, Any]:
        """给签名带 ``config`` 的节点注入的纯 dict（不带 callbacks；B1）。"""
        metadata = {**self.request, **(extra_metadata or {})}
        if self.thread_id:
            metadata.setdefault(CONFIGURABLE_THREAD_ID, self.thread_id)
        config: dict[str, Any] = {
            CONFIG_KEY_METADATA: metadata,
            CONFIG_KEY_CONFIGURABLE: {CONFIGURABLE_THREAD_ID: self.thread_id} if self.thread_id else {},
        }
        if self.recursion_limit:
            config[CONFIG_KEY_RECURSION_LIMIT] = self.recursion_limit
        return config


def _section(config: Mapping[str, Any] | None, key: str) -> Mapping[str, Any]:
    value = config.get(key) if isinstance(config, Mapping) else None
    return value if isinstance(value, Mapping) else {}


EMPTY_RUN_CONTEXT = RunContext()

_current: ContextVar[RunContext] = ContextVar("se_run_context", default=EMPTY_RUN_CONTEXT)


def current_run_context() -> RunContext:
    """不在 run 内时返回空上下文（与现在读不到键时的默认值一致）。"""
    return _current.get()


@contextmanager
def use_run_context(ctx: RunContext) -> Iterator[RunContext]:
    token = _current.set(ctx)
    try:
        yield ctx
    finally:
        _current.reset(token)
