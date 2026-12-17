"""兜底切换的「优先候选」与额度用尽短时排除表（从 ``model_failover`` 拆出）。

统一回退顺序（对齐稿 v1.1 §3，前端 A 路径同一顺序）：
① 目录后继 → ② 可见模型里与原模型显示名相同的那一个 → ③ 对话兜底槽 ``assignments.agent``
→ ④ 用户设置的兜底链 → ⑤ 都没有：模型不可用时停下提示，其它原因按原规则随机。

这里只给出 ①～③（``preferred_fallbacks``），④⑤ 仍由 ``select_fallback_model`` 处理。
原模型显示名优先取本次目录（模型还列着但已调不通时），否则取进程内记住的上一份目录。
纯数据匹配，不写任何供应商名或模型名。
"""

from __future__ import annotations

import dataclasses
import threading
import time
from collections.abc import Callable
from typing import TYPE_CHECKING

from app.agent.model_failover_constants import (
    CODE_MODEL_UNAVAILABLE_NO_FALLBACK,
    HTTP_STATUS_NOT_FOUND,
    QUOTA_EXCLUSION_MAX_ENTRIES,
    QUOTA_EXHAUSTED_EXCLUDE_SECONDS,
)
from app.agent.model_slots import SLOT_AGENT
from app.llm.model_successors import model_name_memory, normalize_display_name
from app.llm.proxy.errors import BackendProxyHttpError, UpstreamErrorInfo, error_category, structured_error_payload

if TYPE_CHECKING:  # 目录模块会拉起凭据 / HTTP 客户端，运行时只在真正取目录时再导入
    from app.llm.model_catalog import CatalogSnapshot


def same_name_model(current: str, snapshot: CatalogSnapshot, *, remembered_name: str = "") -> str:
    """目录里与 *current* 显示名相同（去首尾空白、不分大小写）的第一个其它模型；没有时为空串。"""
    original = next((model.name for model in snapshot.models if model.key == current), "") or remembered_name
    wanted = normalize_display_name(original)
    if not wanted:
        return ""
    for model in snapshot.models:
        if model.key != current and normalize_display_name(model.name) == wanted:
            return model.key
    return ""


def preferred_fallbacks(current: str, snapshot: CatalogSnapshot, agent_slot: str) -> list[str]:
    """回退顺序 ①～③ 的候选（去重、去掉 *current*）。

    后继与同名只在目录里找（后继解析时已核过 to 在 ``models`` 里）；兜底槽在目录取不到
    （= 无法校验）时照样给出，取得到目录时必须在目录里。
    """
    keys = snapshot.keys
    successor = snapshot.successors.get(current, "")
    same_name = same_name_model(current, snapshot, remembered_name=model_name_memory.name_of(current))
    slot = agent_slot.strip()
    slot_ok = bool(slot) and (not keys or slot in keys)
    ordered = [successor, same_name, slot if slot_ok else ""]
    return [key for key in dict.fromkeys(ordered) if key and key != current]


def no_fallback_error(exc: BaseException, envelope: BackendProxyHttpError | None) -> BackendProxyHttpError:
    """模型不可用且没有候选时结束这一轮的结构化错误。

    有原信封（*envelope*）时保留它的关联字段（request_id、上游状态等），只换稳定码并标记不可重试；
    只剩文本的异常按「模型不存在」状态新建一份，文案取脱敏后的原文。
    """
    if envelope is not None:
        info = dataclasses.replace(envelope.info, code=CODE_MODEL_UNAVAILABLE_NO_FALLBACK, retryable=False)
        return BackendProxyHttpError(info)
    detail = str(structured_error_payload(exc).get("detail") or CODE_MODEL_UNAVAILABLE_NO_FALLBACK)
    status = HTTP_STATUS_NOT_FOUND
    info = UpstreamErrorInfo(
        status=status,
        category=error_category(status=status, code=CODE_MODEL_UNAVAILABLE_NO_FALLBACK, detail=detail),
        detail=detail,
        code=CODE_MODEL_UNAVAILABLE_NO_FALLBACK,
        retryable=False,
    )
    return BackendProxyHttpError(info)


def default_agent_slot() -> str:
    """设置页「对话」槽当前指派的模型；没有指派时为空串。"""
    from app.config import model_assignments

    return str(model_assignments.get_snapshot().get(SLOT_AGENT) or "")


class QuotaExclusions:
    """拿到额度用尽（``PROVIDER_QUOTA_EXHAUSTED``）的 model_key 的进程内短时排除表。

    只影响随机兜底池：用户显式配置的兜底链、后继、同名、兜底槽照常尝试（它们失败时
    会按本轮已试过跳过）。条目到期自动失效，表长有上限。
    """

    def __init__(
        self,
        *,
        ttl_seconds: float = QUOTA_EXHAUSTED_EXCLUDE_SECONDS,
        max_entries: int = QUOTA_EXCLUSION_MAX_ENTRIES,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._lock = threading.Lock()
        self._ttl = ttl_seconds
        self._max = max_entries
        self._clock = clock
        self._until: dict[str, float] = {}

    def add(self, key: str) -> None:
        if not key:
            return
        with self._lock:
            self._until[key] = self._clock() + self._ttl
            if len(self._until) > self._max:
                oldest = min(self._until, key=self._until.__getitem__)
                self._until.pop(oldest, None)

    def active(self) -> set[str]:
        now = self._clock()
        with self._lock:
            expired = [key for key, until in self._until.items() if until <= now]
            for key in expired:
                self._until.pop(key, None)
            return set(self._until)

    def clear(self) -> None:
        with self._lock:
            self._until.clear()


quota_exclusions = QuotaExclusions()
