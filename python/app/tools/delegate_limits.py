"""子代理的设置项取值规则。

- 并发上限：设置页「子代理并发上限」（1–6，默认 6），单个对话里每轮派发与后台同时在跑共用这一个值，
  上限是 ``SUBAGENT_MAX_PARALLEL_CALLS``。调低只为限制模型请求与本机进程数；宿主沙箱池（每个仓库
  ``SUBAGENT_SANDBOX_POOL_SIZE`` 个槽位，全应用共用）另算，不随它变。
- 影子仓库排除规则：非 git 项目拍快照时在内置清单与项目 ``.gitignore`` 之外再排除的 gitignore 规则，
  每次 ``branch_create`` 带给宿主（方案 §2.4.4）。
"""

from __future__ import annotations

from app.config import config
from app.tools.delegate_constants import (
    SUBAGENT_CONCURRENCY_MIN,
    SUBAGENT_MAX_PARALLEL_CALLS,
    SUBAGENT_SHADOW_RULE_MAX_CHARS,
    SUBAGENT_SHADOW_RULES_MAX,
)


def clamp_concurrency(value: object) -> int | None:
    """合法取值原样返回，非法返回 ``None``（调用方决定忽略还是报错）。"""
    if isinstance(value, bool):
        return None
    try:
        number = int(value)  # type: ignore[call-overload]
    except (TypeError, ValueError):
        return None
    if SUBAGENT_CONCURRENCY_MIN <= number <= SUBAGENT_MAX_PARALLEL_CALLS:
        return number
    return None


def subagent_concurrency() -> int:
    """当前生效的并发上限；配置被写坏时回落到最大值。"""
    return clamp_concurrency(config.subagent_max_concurrency) or SUBAGENT_MAX_PARALLEL_CALLS


def normalize_shadow_rules(value: object) -> list[str] | None:
    """排除规则整表：去首尾空白、去空行与含换行的、丢掉超长的、去重，最多 ``SUBAGENT_SHADOW_RULES_MAX`` 条。

    不是字符串列表时返回 ``None``（调用方决定忽略还是报错）。
    """
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        return None
    rules: list[str] = []
    for item in value:
        rule = item.strip()
        if not rule or any(ch in rule for ch in "\r\n\0") or len(rule) > SUBAGENT_SHADOW_RULE_MAX_CHARS:
            continue
        if rule not in rules:
            rules.append(rule)
    return rules[:SUBAGENT_SHADOW_RULES_MAX]


def shadow_rules() -> list[str]:
    """当前设置里的排除规则（配置被写坏时为空）。"""
    return normalize_shadow_rules(config.subagent_shadow_excludes) or []
