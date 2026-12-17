"""DAB 错误信封里 `upstream_error` 的显式键白名单投影，以及信封字段的安全读取原语。

从 ``errors.py`` 拆出：只读**显式白名单键**（修复清单 2026-09-10 第 4 项）。网关把可操作
信息放在 `upstream_error` 里——`CONTEXT_TIER_LIMIT_EXCEEDED` 的 token 差值、
`INVALID_TOOL_HISTORY` 的破损位置、`IDEMPOTENCY_STREAM_NOT_REPLAYABLE` 的原始尝试结束原因。
其余任何键（可能含供应商原文 / 请求正文 / 凭据）一律不读。
"""

from __future__ import annotations

import re
from typing import Any, Final

UPSTREAM_ERROR_ESTIMATED_TOKENS: Final = "estimated_tokens"
UPSTREAM_ERROR_CONTEXT_WINDOW_TOKENS: Final = "context_window_tokens"
#: MH：上游在超长报错里自己写的窗口（真实窗口）；超长先压缩时优先按它压（``overflow_compact``）。
UPSTREAM_ERROR_UPSTREAM_WINDOW_TOKENS: Final = "upstream_context_window_tokens"
UPSTREAM_ERROR_ORIGINAL_CODE: Final = "original_error_code"
UPSTREAM_ERROR_INT_FIELDS: Final = (
    UPSTREAM_ERROR_ESTIMATED_TOKENS,
    UPSTREAM_ERROR_CONTEXT_WINDOW_TOKENS,
    UPSTREAM_ERROR_UPSTREAM_WINDOW_TOKENS,
    "violation_count",
)
UPSTREAM_ERROR_CODE_FIELDS: Final = (UPSTREAM_ERROR_ORIGINAL_CODE,)
UPSTREAM_ERROR_VIOLATIONS_FIELD: Final = "violations"
UPSTREAM_ERROR_VIOLATIONS_MAX: Final = 20
UPSTREAM_ERROR_FIELDS: Final = (
    *UPSTREAM_ERROR_INT_FIELDS,
    *UPSTREAM_ERROR_CODE_FIELDS,
    UPSTREAM_ERROR_VIOLATIONS_FIELD,
)
_CODE_MAX_CHARS: Final = 100
#: 旧版 DAB 「企业 Skill 版本不可执行」409 的冲突分类。前端靠 code + category 同时命中识别，
#: 故仅在 409 时原样透传；其余状态 / 取值仍由 `errors.error_category` 本地重算，不信任上游。
CATEGORY_DAB_ENCRYPTION_SKILL: Final = "dab_encryption_skill"
_PASSTHROUGH_CATEGORIES: Final = frozenset({CATEGORY_DAB_ENCRYPTION_SKILL})
_PASSTHROUGH_STATUS: Final = 409
_CATEGORY_FIELD: Final = "category"
_SAFE_ID = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")


def safe_id(value: Any) -> str | None:
    text = str(value or "").strip()
    return text if _SAFE_ID.fullmatch(text) else None


def passthrough_category(status: int, *sources: dict[str, Any]) -> str | None:
    """409 信封里白名单内的 category（原样透传）；其它状态 / 取值一律返回 None。"""
    if status != _PASSTHROUGH_STATUS:
        return None
    return next((src[_CATEGORY_FIELD] for src in sources if src.get(_CATEGORY_FIELD) in _PASSTHROUGH_CATEGORIES), None)


def as_mapping(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def safe_int(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().lstrip("-").isdigit():
        return int(value)
    return None


def upstream_error_snapshot(value: Any) -> dict[str, Any] | None:
    """`upstream_error` 的显式键白名单投影：整数 / 短码 / `violations[].message_index`。"""
    mapping = as_mapping(value)
    if not mapping:
        return None
    out: dict[str, Any] = {}
    for key in UPSTREAM_ERROR_INT_FIELDS:
        number = safe_int(mapping.get(key))
        if number is not None:
            out[key] = number
    for key in UPSTREAM_ERROR_CODE_FIELDS:
        code = safe_id(mapping.get(key))
        if code:
            out[key] = code[:_CODE_MAX_CHARS]
    violations_raw = mapping.get(UPSTREAM_ERROR_VIOLATIONS_FIELD)
    if isinstance(violations_raw, list):
        violations: list[dict[str, int]] = []
        for item in violations_raw[:UPSTREAM_ERROR_VIOLATIONS_MAX]:
            index = safe_int(as_mapping(item).get("message_index"))
            if index is not None:
                violations.append({"message_index": index})
        if violations:
            out[UPSTREAM_ERROR_VIOLATIONS_FIELD] = violations
    return out or None
