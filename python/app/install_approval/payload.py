"""安装审批卡载荷的构造（结构文档 §2.1）。

风险码只由宿主评估，这里原样转述；条目字段只做类型收敛（字符串 / 字符串列表），
env 只带变量名，从不带值。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from app.install_approval.constants import (
    APPROVAL_KIND_ABILITY_INSTALL,
    KEY_ARGS,
    KEY_COMMAND,
    KEY_ENV_NAMES,
    KEY_ITEMS,
    KEY_KIND,
    KEY_NAME,
    KEY_PREVIEW_TOKEN,
    KEY_RISK,
    KEY_SOURCE,
    KEY_SUBJECT,
    SOURCES,
    SUBJECTS,
)


def _strings(value: Any) -> list[str]:
    if not isinstance(value, list | tuple):
        return []
    return [item for item in value if isinstance(item, str)]


def build_item(
    *,
    name: str,
    command: str,
    args: Iterable[str],
    env_names: Iterable[str],
    source: str,
    risk: Iterable[str],
) -> dict[str, Any]:
    if source not in SOURCES:
        raise ValueError(f"unknown install source: {source}")
    return {
        KEY_NAME: str(name),
        KEY_COMMAND: str(command),
        KEY_ARGS: _strings(list(args)),
        KEY_ENV_NAMES: _strings(list(env_names)),
        KEY_SOURCE: source,
        KEY_RISK: _strings(list(risk)),
    }


def item_from_host(server: Mapping[str, Any], source: str) -> dict[str, Any]:
    """宿主 preview 返回的一条 ``{name, command, args, env_names, risk}`` → 卡片条目。"""
    return build_item(
        name=str(server.get(KEY_NAME) or ""),
        command=str(server.get(KEY_COMMAND) or ""),
        args=_strings(server.get(KEY_ARGS)),
        env_names=_strings(server.get(KEY_ENV_NAMES)),
        source=source,
        risk=_strings(server.get(KEY_RISK)),
    )


def build_payload(subject: str, preview_token: str, items: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    if subject not in SUBJECTS:
        raise ValueError(f"unknown install subject: {subject}")
    return {
        KEY_KIND: APPROVAL_KIND_ABILITY_INSTALL,
        KEY_SUBJECT: subject,
        KEY_PREVIEW_TOKEN: preview_token,
        KEY_ITEMS: [dict(item) for item in items],
    }
