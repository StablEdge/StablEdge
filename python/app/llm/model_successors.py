"""模型后继声明（DAB `GET /models` 顶层 `model_successors`）与显示名记忆。

- ``parse_model_successors``：`[{from_model_key, to_model_key}]` → ``{from: to}``。只跟 1 跳（服务端已展平）；
  to 为空、等于 from、或不在本次 `models` 里都当没声明；字段缺省 / null / 空数组 = 没有声明。
- ``ModelNameMemory``：进程内记住见过的 ``model_key → 显示名``。模型下架后已不在目录里，
  回退顺序第 ② 步「同名模型」要拿它的旧显示名去匹配；只记本进程见过的目录。

纯数据处理，不写任何供应商名或模型名。
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from collections.abc import Iterable
from typing import Any, Final

#: 顶层字段名与条目字段名（与 DAB 对齐稿 v1.1 §1 逐字一致）。
SUCCESSORS_FIELD: Final = "model_successors"
SUCCESSOR_FROM_FIELD: Final = "from_model_key"
SUCCESSOR_TO_FIELD: Final = "to_model_key"
#: 显示名记忆最多保留的 key 数；超出时丢最久没出现在目录里的。
MODEL_NAME_MEMORY_MAX_ENTRIES: Final = 512


def parse_model_successors(raw: Any, model_keys: Iterable[str]) -> dict[str, str]:
    """解析后继声明；形状不对的条目丢掉，同一个 from 只认第一条。"""
    if not isinstance(raw, list):
        return {}
    visible = set(model_keys)
    successors: dict[str, str] = {}
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        source = str(entry.get(SUCCESSOR_FROM_FIELD) or "").strip()
        target = str(entry.get(SUCCESSOR_TO_FIELD) or "").strip()
        if not source or not target or source == target or target not in visible:
            continue
        successors.setdefault(source, target)
    return successors


def normalize_display_name(name: str) -> str:
    """同名比较口径：去首尾空白、不分大小写。"""
    return name.strip().casefold()


class ModelNameMemory:
    """进程内 ``model_key → 显示名`` 记忆（线程安全、有上限）。"""

    def __init__(self, max_entries: int = MODEL_NAME_MEMORY_MAX_ENTRIES) -> None:
        self._lock = threading.Lock()
        self._max = max_entries
        self._names: OrderedDict[str, str] = OrderedDict()

    def remember(self, pairs: Iterable[tuple[str, str]]) -> None:
        with self._lock:
            for key, name in pairs:
                if not key or not name:
                    continue
                self._names[key] = name
                self._names.move_to_end(key)
            while len(self._names) > self._max:
                self._names.popitem(last=False)

    def name_of(self, key: str) -> str:
        with self._lock:
            return self._names.get(key, "")

    def clear(self) -> None:
        with self._lock:
            self._names.clear()


model_name_memory = ModelNameMemory()
