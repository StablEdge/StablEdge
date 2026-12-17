"""判定目标规则集是否已被当前生效规则集完全覆盖（方案 C：子集放行）。

bundle 指纹由作用域组合决定：cwd 在父目录与子目录、或已见过的兄弟目录之间来回切换时，
即使规则正文没变也会失配，导致每次切换都被 PROJECT_INSTRUCTIONS_REFRESH_REQUIRED 拦下。

覆盖判定按规则文件条目比较，条目身份为 (成员, 相对路径, 作用域根, 内容哈希)：
- 新目标的全部规则文件条目都出现在当前生效条目中（含空集）→ 模型在本轮已见过全部
  适用规则，放行且不改写生效作用域；
- 出现当前未生效的规则文件，或同路径规则内容已更新（内容哈希不同）→ 不覆盖，仍须刷新。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

RuleEntryKey = tuple[str, str, str, str]


def _entry_key(member_id: str, entry: Mapping[str, Any]) -> RuleEntryKey:
    # 缺少内容哈希时退回正文本身，保证内容变化一定改变条目身份。
    content_identity = str(entry.get("content_hash") or "") or str(entry.get("content") or "")
    return (
        member_id,
        str(entry.get("relative_path") or ""),
        str(entry.get("scope_root") or ""),
        content_identity,
    )


def rule_entry_keys(snapshots: Iterable[Any]) -> set[RuleEntryKey]:
    """收集一组作用域快照里全部规则文件条目的身份；非字典项忽略。"""
    keys: set[RuleEntryKey] = set()
    for snapshot in snapshots:
        if not isinstance(snapshot, Mapping):
            continue
        member_id = str(snapshot.get("member_id") or "")
        for entry in snapshot.get("entries") or ():
            if isinstance(entry, Mapping):
                keys.add(_entry_key(member_id, entry))
    return keys


def rulesets_covered_by_active(targets: Iterable[Any], active: Iterable[Any]) -> bool:
    """目标作用域的规则条目是当前生效条目的子集（含空集）时返回 True。"""
    return rule_entry_keys(targets) <= rule_entry_keys(active)
