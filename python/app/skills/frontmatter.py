"""SKILL.md frontmatter 标量的宽容归一化（纯函数，供 `registry.SkillMetadata` 校验器调用）。"""

from __future__ import annotations

from typing import Any


def coerce_version_scalar(value: Any) -> Any:
    """`version: 2.1` 不加引号在 YAML 里是 float；按字符串收下而不是让整份 SKILL.md
    校验失败（校验失败 = 该 Skill 从注册表消失，宿主随即把它当作已删除）。

    `2.1` → "2.1"、`2` → "2"、`2.0` → "2.0"（repr 保留作者写法，不做数值归一）；
    `true` → "true"；None / str 原样返回；其余类型交给 pydantic 报错。
    """
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, int | float):
        return repr(value)
    return value
