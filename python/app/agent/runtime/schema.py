"""从 State TypedDict 解析声明键与 reducer（对齐稿 §2.3 B7、§4.1）。

规则与 langgraph 1.2.16 ``StateGraph`` 一致：

- 键集合取 ``get_type_hints(schema, include_extras=True)``；
- ``Annotated[T, ..., f]`` 的最后一个元数据若可调用，且恰有两个位置参数，就是该键的 reducer；
  可调用但参数个数不对抛 ``ValueError``（文案同 langgraph）；
- 有 reducer 的键初值是 ``T`` 的无参构造（``list[...]`` → ``[]``），构造不了就视为未写过；
- 其余键「后写覆盖」，从没写过的键不出现在 state 里；
- 更新里没声明的键静默丢弃。
"""

from __future__ import annotations

import collections.abc
import inspect
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final, get_type_hints

from app.agent.runtime.errors import AgentGraphUpdateError

Reducer = Callable[[Any, Any], Any]

_POSITIONAL: Final = (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
#: 抽象容器类型换成可构造的具体类型（同 langgraph ``BinaryOperatorAggregate``）。
_CONCRETE: Final[Mapping[Any, type]] = {
    collections.abc.Sequence: list,
    collections.abc.MutableSequence: list,
    collections.abc.Set: set,
    collections.abc.MutableSet: set,
    collections.abc.Mapping: dict,
    collections.abc.MutableMapping: dict,
}


def _reducer_of(hint: Any) -> Reducer | None:
    meta = getattr(hint, "__metadata__", None)
    if not meta or not callable(meta[-1]):
        return None
    sig = inspect.signature(meta[-1])
    if sum(p.kind in _POSITIONAL for p in sig.parameters.values()) != 2:
        raise ValueError(f"Invalid reducer signature. Expected (a, b) -> c. Got {sig}")
    return meta[-1]


def _initial_factory(hint: Any) -> Callable[[], Any] | None:
    base = hint
    while hasattr(base, "__origin__"):
        base = base.__origin__
    base = _CONCRETE.get(base, base)
    try:
        base()
    except Exception:
        return None
    return base


@dataclass(frozen=True, slots=True)
class StateSchema:
    keys: tuple[str, ...]
    reducers: Mapping[str, Reducer]
    initials: Mapping[str, Callable[[], Any]]

    @classmethod
    def from_typed_dict(cls, schema: type) -> StateSchema:
        hints = get_type_hints(schema, include_extras=True)
        reducers: dict[str, Reducer] = {}
        initials: dict[str, Callable[[], Any]] = {}
        for key, hint in hints.items():
            reducer = _reducer_of(hint)
            if reducer is None:
                continue
            reducers[key] = reducer
            factory = _initial_factory(hint)
            if factory is not None:
                initials[key] = factory
        return cls(keys=tuple(hints), reducers=reducers, initials=initials)

    def initial_state(self) -> dict[str, Any]:
        return {key: factory() for key, factory in self.initials.items()}

    def updates_from(self, value: Any) -> list[tuple[str, Any]]:
        """节点返回值 → 声明键的更新列表。``None`` 表示不更新；非 dict 抛错（B7 过滤在这里）。"""
        if value is None:
            return []
        if not isinstance(value, dict):
            raise AgentGraphUpdateError.invalid_return(value)
        declared = set(self.keys)
        return [(key, item) for key, item in value.items() if key in declared]

    def apply(self, state: Mapping[str, Any], updates: list[tuple[str, Any]]) -> dict[str, Any]:
        """返回新 state；不改传入的 dict。有 reducer 的键归约，其余键覆盖。"""
        merged = dict(state)
        for key, item in updates:
            reducer = self.reducers.get(key)
            if reducer is not None and key in merged:
                merged[key] = reducer(merged[key], item)
            else:
                merged[key] = item
        return merged
