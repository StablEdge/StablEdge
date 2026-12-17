"""个人余额不足（DAB 402 `PERSONAL_BALANCE_INSUFFICIENT`，Q-301/302）时的余额白名单投影。

DAB 在 detail 里平铺 `currency` / `available` / `balance` / `gift_balance`（金额是元的十进制字符串，
带 8 位小数，可能为负，即欠款）。透支保护（Q-305）拦下时还多平铺 `estimated_cost`（本次预估费用）和
`overdraft_limit`（最多能欠多少），同样是元的十进制字符串。sidecar 只在这个错误码下读这几个键，校验成短币种码和
金额字符串后放进错误帧的 `personal_balance`，桌面据此写「余额不足（当前 ¥-1.23）」或「本次预计约 ¥x，
超出可透支额度 ¥y」。其余错误码、其余键一律不读。
"""

from __future__ import annotations

import re
from typing import Any, Final

CODE_PERSONAL_BALANCE_INSUFFICIENT: Final = "PERSONAL_BALANCE_INSUFFICIENT"
CODE_REAL_NAME_REQUIRED: Final = "REAL_NAME_REQUIRED"
#: 个人身份门槛（Q-301/304）的稳定码→HTTP 状态：流内事件缺 status 时用；不自动重试，充值 / 实名后由用户手动重试。
PERSONAL_GATE_STATUS: Final = {CODE_PERSONAL_BALANCE_INSUFFICIENT: 402, CODE_REAL_NAME_REQUIRED: 403}
PERSONAL_BALANCE_FIELD: Final = "personal_balance"
_CURRENCY_FIELD: Final = "currency"
_AMOUNT_FIELDS: Final = (
    "available",
    "balance",
    "gift_balance",
    "estimated_cost",
    "overdraft_limit",
)
_CURRENCY = re.compile(r"^[A-Z]{3}$")
#: 元的十进制字符串：可负，整数部分最多 12 位，小数最多 8 位（DAB 固定写 8 位）。
_AMOUNT = re.compile(r"^-?\d{1,12}(?:\.\d{1,8})?$")


def _amount(value: Any) -> str | None:
    if isinstance(value, bool) or not isinstance(value, str | int | float):
        return None
    text = str(value).strip()
    return text if _AMOUNT.fullmatch(text) else None


def personal_balance_snapshot(code: str | None, *sources: dict[str, Any]) -> dict[str, str] | None:
    """余额不足时取第一个带合法币种的来源，投影成 `{currency, available?, balance?, ...}`（键见 `_AMOUNT_FIELDS`）。

    每个来源先看它嵌套的 `personal_balance`（sidecar 自己的帧），再看它平铺的字段（DAB 的 detail）。
    `available` 和 `balance` 都没有时返回 None（只有币种没有金额，桌面就只说「余额不足」）。
    """
    if (code or "").upper() != CODE_PERSONAL_BALANCE_INSUFFICIENT:
        return None
    for outer in sources:
        if not isinstance(outer, dict):
            continue
        for source in (outer.get(PERSONAL_BALANCE_FIELD), outer):
            out = _project(source)
            if out is not None:
                return out
    return None


def _project(source: Any) -> dict[str, str] | None:
    if not isinstance(source, dict):
        return None
    currency = source.get(_CURRENCY_FIELD)
    if not isinstance(currency, str) or not _CURRENCY.fullmatch(currency.strip().upper()):
        return None
    out = {_CURRENCY_FIELD: currency.strip().upper()}
    for key in _AMOUNT_FIELDS:
        amount = _amount(source.get(key))
        if amount is not None:
            out[key] = amount
    return out if "available" in out or "balance" in out else None
