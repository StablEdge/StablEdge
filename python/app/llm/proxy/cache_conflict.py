"""DAB 前缀冲突 409 信封里的 ``next_free_epoch``：解析与沿异常链读取。

DAB 定稿：字段在 409 信封顶层（与 ``safe_to_rebase`` 平级，不在 ``details`` 里），只在
``code=cache_prefix_drift`` 时出现，取值是该会话所有已注册 epoch（不分模型）的最大值 + 1，
类型是十进制数字字符串；DAB 查询失败时不带。桌面端 int 与数字字符串都接受，其余一律当作缺失。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

#: 409 信封里 DAB 建议的下一个空闲 epoch 的字段名（DAB 定稿）。
NEXT_FREE_EPOCH_FIELD: Final = "next_free_epoch"
#: 合法 epoch 的下界与上界；越界当作缺失，免得一个坏值把 epoch 推到 Host 存不下的地方。
NEXT_FREE_EPOCH_MIN: Final = 1
NEXT_FREE_EPOCH_MAX: Final = 2**31 - 1


def parse_next_free_epoch(value: Any) -> int | None:
    """接受正整数或十进制数字字符串；bool、负数、小数、空串、超界都返回 None。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        parsed = value
    elif isinstance(value, str) and value.strip().isascii() and value.strip().isdigit():
        parsed = int(value.strip())
    else:
        return None
    return parsed if NEXT_FREE_EPOCH_MIN <= parsed <= NEXT_FREE_EPOCH_MAX else None


def next_free_epoch_from(*envelopes: Mapping[str, Any] | None) -> int | None:
    """按顺序取第一个带合法 ``next_free_epoch`` 的信封层的值。"""
    for envelope in envelopes:
        if isinstance(envelope, Mapping):
            parsed = parse_next_free_epoch(envelope.get(NEXT_FREE_EPOCH_FIELD))
            if parsed is not None:
                return parsed
    return None


def next_free_epoch_of(exc: BaseException | None) -> int | None:
    """沿 ``__cause__`` / ``__context__`` 链找第一个带 next_free_epoch 的 BackendProxyHttpError。

    按 ``info.next_free_epoch`` 鸭子类型读取，避免与 ``errors`` 模块循环导入。
    """
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        parsed = parse_next_free_epoch(getattr(getattr(current, "info", None), NEXT_FREE_EPOCH_FIELD, None))
        if parsed is not None:
            return parsed
        current = current.__cause__ or current.__context__
    return None
