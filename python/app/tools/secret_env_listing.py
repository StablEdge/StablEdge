"""secret_env 列表的文本格式与命名组辅助（Q-84）。

宿主网关的列表条目已按组表标好 ``group``（组名）与 ``groupId``；空组宿主会自动删除，所以从条目
就能还原全部命名组，不必另取组表。组名比较大小写不敏感，与宿主 ``group::fold`` 同口径。
"""

from __future__ import annotations

import unicodedata
from typing import Any

from app.tools.generated_secret_env_contract import SECRET_ENV_GROUP_MAX, SECRET_ENV_GROUP_NAME_MAX_CHARS

#: 列表只含当前作用域（当前公司 / 账号）的密钥；切换公司或账号后看到的是另一份。
SCOPE_NOTE = "（只显示当前公司/账号下的密钥）"
#: 与宿主 `cicd::constants` 对齐：列表里代码托管令牌条目的来源标记。
TOKEN_ENV_SOURCE = "forge"
#: 与宿主 `security::secret_env::codes` 对齐。
SECRET_ENV_GROUP_FULL = "SECRET_ENV_GROUP_FULL"
SECRET_ENV_GROUP_NAME_INVALID = "SECRET_ENV_GROUP_NAME_INVALID"


def fold(name: str) -> str:
    return name.strip().lower()


def group_members(entries: list[dict[str, Any]]) -> dict[str, list[str]]:
    """组名 → 成员变量名，按组在列表里第一次出现的顺序。"""
    groups: dict[str, list[str]] = {}
    for entry in entries:
        group = str(entry.get("group") or "").strip()
        if group:
            groups.setdefault(group, []).append(str(entry.get("name")))
    return groups


def find_group(entries: list[dict[str, Any]], group: str) -> tuple[str, list[str]] | None:
    """按大小写不敏感的组名找已有组，返回 ``(库里的组名, 成员)``；没有返回 ``None``。"""
    wanted = fold(group)
    for name, members in group_members(entries).items():
        if fold(name) == wanted:
            return name, members
    return None


def expand_names(entries: list[dict[str, Any]], names: list[str], groups: list[str] | None) -> list[str]:
    """``secret_env`` 加上 ``secret_group`` 各组成员（去重），供主机授权卡列出实际要送的变量。"""
    expanded = list(names)
    for group in groups or []:
        found = find_group(entries, str(group))
        for member in found[1] if found else []:
            if member not in expanded:
                expanded.append(member)
    return expanded


def group_problem(entries: list[dict[str, Any]], names: list[str], group: str) -> str | None:
    """request 带 group 时的预检：组名不合法或放进去会超上限时返回给模型的说明，否则 ``None``。"""
    if len(group) > SECRET_ENV_GROUP_NAME_MAX_CHARS or any(unicodedata.category(ch) == "Cc" for ch in group):
        return f"{SECRET_ENV_GROUP_NAME_INVALID}：group 须为 1~{SECRET_ENV_GROUP_NAME_MAX_CHARS} 个字符且不含控制字符，未弹卡。"
    found = find_group(entries, group)
    members = found[1] if found else []
    combined = set(members) | set(names)
    if len(combined) <= SECRET_ENV_GROUP_MAX:
        return None
    return (
        f"{SECRET_ENV_GROUP_FULL}：组「{found[0] if found else group}」已有 {len(members)} 个变量，"
        f"加上这次的变量共 {len(combined)} 个，超过每组上限 {SECRET_ENV_GROUP_MAX}，未弹卡。"
        "换一个组名、少放几个变量，或请用户到「设置」里整理分组。"
    )


def saved_group_note(entries: list[dict[str, Any]], names: list[str]) -> str:
    """录入后的分组提示：以宿主实际写入的组为准（用户可能在卡片上改了组名）；不在同一组时不提。"""
    groups = {str(entry.get("group") or "").strip() for entry in entries if entry.get("name") in names}
    group = groups.pop() if len(groups) == 1 else ""
    if not group:
        return ""
    return f"这些变量在组「{group}」里，整组注入可用 terminal(action='execute', secret_group={[group]!r}, ...)。"


def format_list(entries: list[dict[str, Any]]) -> str:
    if not entries:
        return (
            f"还没有保存任何密钥变量{SCOPE_NOTE}。"
            "需要时用 secret_env(action='request', names=[...], description=..., group=...) 请用户录入。"
        )
    lines = [f"可用的密钥环境变量{SCOPE_NOTE}（值不可见；在 terminal execute 的 secret_env 里按名字注入）："]
    groups = group_members(entries)
    for name, members in groups.items():
        lines.append(f"组「{name}」（{len(members)}/{SECRET_ENV_GROUP_MAX}，整组注入用 secret_group={[name]!r}）：")
        lines.extend(_format_entry(entry) for entry in entries if str(entry.get("group") or "").strip() == name)
    rest = [entry for entry in entries if not str(entry.get("group") or "").strip()]
    if groups and rest:
        lines.append("未分组：")
    lines.extend(_format_entry(entry) for entry in rest)
    return "\n".join(lines)


def _format_entry(entry: dict[str, Any]) -> str:
    if entry.get("source") == TOKEN_ENV_SOURCE:
        return _format_token_entry(entry)
    status = "可用" if entry.get("available") else "不可用（值丢失，需重新录入）"
    parts = [f"- {entry.get('name')}：{status}"]
    if entry.get("description"):
        parts.append(f"用途：{entry['description']}")
    if entry.get("group"):
        parts.append(f"组：{entry['group']}")
    return "；".join(parts)


def _format_token_entry(entry: dict[str, Any]) -> str:
    name = entry.get("name")
    if entry.get("available"):
        return f"- {name}：可用（代码托管账号 {entry.get('description')}；每条对话首次注入需用户确认）"
    return f"- {name}：未连接代码托管账号（可用 request 请用户登记令牌，或到「设置 › 远程」连接）"
