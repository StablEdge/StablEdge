"""DAB「Skill 工具结果没通过校验」整轮拒绝（Q279）的信封解析。

DAB 在 provider 派发前校验会话里的 Skill 工具结果，不通过就整轮 400：

- 流式：HTTP 200，SSE `type="error"` 帧，字段在根层；
- 非流式：HTTP 400，body 为 ``{"detail": {...}}``；
- 也可能只出现在 ``error.{...}`` 嵌套位置。

字段：``category="dab_encryption_skill"``、``code``、``details.tool_use_ids``（新版，数组）/
``details.tool_use_id``（单个）；旧版 details 可能是 ``{}``。只按 tool_use_id 定位，
不用 message_index / block_index（下标随本地历史重建漂移，id 不会）。

不走「替换 + 重发」、保持原逻辑的三类（判定为非 Skill 校验错误）：

- 配对类（``TOOL_PAIR_INVALID`` / ``ENCRYPTION_SKILL_TOOL_PAIR_INVALID``）：是历史结构破损，
  换掉一条结果的正文修不好，沿用原有的配对修复 / 新建对话出口；显式码表精确匹配，
  以后新增的码不会被误认成配对类；
- ``SKILL_VERSION_NOT_EXECUTABLE``：旧版「Skill 已下线」，前端有目录同步 + 提示重试的流程，
  sidecar 不重发、不改写历史；
- ``retryable=true``：瞬时故障（如权威服务暂不可用），结果本身没问题，替换会白白丢掉它。

``retryable=false`` 只表示「原样重发不行」，不影响替换之后的那一次重发。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from .upstream_error import CATEGORY_DAB_ENCRYPTION_SKILL, safe_id

FIELD_CATEGORY: Final = "category"
FIELD_CODE: Final = "code"
FIELD_DETAILS: Final = "details"
FIELD_RETRYABLE: Final = "retryable"
FIELD_TOOL_USE_ID: Final = "tool_use_id"
FIELD_TOOL_USE_IDS: Final = "tool_use_ids"
#: 信封可能出现的嵌套位置（根层之外）；按此顺序查找。
ENVELOPE_NESTED_FIELDS: Final = ("detail", "error")

CODE_TOOL_PAIR_INVALID: Final = "TOOL_PAIR_INVALID"
CODE_ENCRYPTION_SKILL_TOOL_PAIR_INVALID: Final = "ENCRYPTION_SKILL_TOOL_PAIR_INVALID"
CODE_SKILL_VERSION_NOT_EXECUTABLE: Final = "SKILL_VERSION_NOT_EXECUTABLE"
#: 同一 category 下保持原逻辑、不做替换重发的码（理由见模块说明）。
EXCLUDED_CODES: Final = frozenset(
    {CODE_TOOL_PAIR_INVALID, CODE_ENCRYPTION_SKILL_TOOL_PAIR_INVALID, CODE_SKILL_VERSION_NOT_EXECUTABLE}
)
#: 单次错误最多采信的 tool_use_id 个数；超出的丢弃，防异常信封撑爆历史改写。
MAX_TOOL_USE_IDS: Final = 64

SkillValidationVerdict = tuple[bool, list[str]]
_NOT_SKILL: Final[SkillValidationVerdict] = (False, [])


def _envelopes(raw: Any) -> list[Mapping[str, Any]]:
    if not isinstance(raw, Mapping):
        return []
    nested = [raw[field] for field in ENVELOPE_NESTED_FIELDS if isinstance(raw.get(field), Mapping)]
    return [raw, *nested]


def _ids_from_details(details: Any) -> list[str]:
    if not isinstance(details, Mapping):
        return []
    many = details.get(FIELD_TOOL_USE_IDS)
    candidates = many if isinstance(many, list) else [details.get(FIELD_TOOL_USE_ID)]
    ids = [clean for clean in (safe_id(item) if isinstance(item, str) else None for item in candidates) if clean]
    return list(dict.fromkeys(ids))[:MAX_TOOL_USE_IDS]


def parse_skill_validation_error(raw: Any) -> SkillValidationVerdict:
    """DAB 错误信封 → ``(是否 Skill 结果校验错误, tool_use_ids)``。纯函数，不抛异常。

    兼容根层 / ``detail.{}`` / ``error.{}`` 三种位置，``tool_use_ids`` 数组与单个
    ``tool_use_id`` 两种形式（数组优先）。命中但拿不到 id 时返回 ``(True, [])``：
    调用方据此不重发、直接结束这一轮。
    """
    envelopes = _envelopes(raw)
    matched = next((env for env in envelopes if env.get(FIELD_CATEGORY) == CATEGORY_DAB_ENCRYPTION_SKILL), None)
    if matched is None:
        return _NOT_SKILL
    if str(matched.get(FIELD_CODE) or "").upper() in EXCLUDED_CODES:
        return _NOT_SKILL
    if matched.get(FIELD_RETRYABLE) is True:
        return _NOT_SKILL
    ids = _ids_from_details(matched.get(FIELD_DETAILS))
    if not ids:
        ids = next((found for env in envelopes if (found := _ids_from_details(env.get(FIELD_DETAILS)))), [])
    return True, ids


def skill_validation_ids(raw: Any) -> tuple[str, ...] | None:
    """挂到 ``UpstreamErrorInfo`` 上的形态：非 Skill 校验错误为 ``None``，命中为 id 元组（可能为空）。"""
    matched, ids = parse_skill_validation_error(raw)
    return tuple(ids) if matched else None
