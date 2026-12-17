"""判定目标作用域的规则正文是否已经在当前上下文里送达过。

生效规则集只描述"本轮按哪些作用域加载了规则"，每轮开始时只含工作区根，刷新时也只
换成当前这批调用涉及的作用域。在两个仓库之间来回操作、或跨轮再碰同一仓库时，
规则正文明明已经随此前的预检结果留在历史里，却会被再次判为"未生效"而整批打回。

这里按模型实际能看到的内容判断：历史工具结果里 ``<refreshed_project_instructions>``
块中逐字包含某作用域的全部规则条目，就视为已送达，预检放行。上下文压缩后这些块
不在消息里了，判定自然回到"未送达"，规则会重新下发。

只有系统写出的块算数：执行过的工具输出（文件、终端、网页……）在进入 ToolMessage 与事件流之前已把
同名标签转义（``escape_rule_tags``），写入块时规则正文里的同名标签也转义，比对时按转义后的正文逐字匹配。
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Any

from app.primitives.messages import ToolMessage

REFRESHED_RULES_TAG = "refreshed_project_instructions"
DELIVERED_RULESETS_KEY = "project_instruction_delivered_rulesets"
_OPEN_TAG = f"<{REFRESHED_RULES_TAG}>"
_CLOSE_TAG = f"</{REFRESHED_RULES_TAG}>"
_ESCAPED_LT = "&lt;"
_RULE_TAG_OPENER_RE = re.compile(rf"<(\s*/?\s*{re.escape(REFRESHED_RULES_TAG)})", re.IGNORECASE)


def escape_rule_tags(text: str) -> str:
    """正文里的规则刷新标签转义，保证真正的刷新块只由系统写出。

    与 ``escape_definition_tags`` 同一规则：不区分大小写，``/`` 两侧允许空白，只把开头的
    ``<`` 换成 ``&lt;``；转义后不再含 ``<``，重复转义结果不变。
    """
    return _RULE_TAG_OPENER_RE.sub(_ESCAPED_LT + r"\1", text)


def refreshed_rules_block(rules: str) -> str:
    """系统写出的规则刷新块；正文里的同名标签先转义。"""
    return f"{_OPEN_TAG}\n{escape_rule_tags(rules)}\n{_CLOSE_TAG}"


def _normalize(text: str) -> str:
    return text.replace("\r\n", "\n").strip()


def delivered_rule_blocks(messages: Iterable[Any]) -> list[str]:
    """历史工具结果里全部规则刷新块的正文。"""
    blocks: list[str] = []
    for message in messages:
        if not isinstance(message, ToolMessage) or not isinstance(message.content, str):
            continue
        content = message.content
        start = content.find(_OPEN_TAG)
        while start != -1:
            end = content.find(_CLOSE_TAG, start)
            if end == -1:
                break
            blocks.append(_normalize(content[start + len(_OPEN_TAG) : end]))
            start = content.find(_OPEN_TAG, end)
    return blocks


def _rule_texts(snapshot: Mapping[str, Any]) -> list[str]:
    texts = [
        escape_rule_tags(_normalize(str(entry.get("content") or "")))
        for entry in snapshot.get("entries") or ()
        if isinstance(entry, Mapping)
    ]
    texts = [text for text in texts if text]
    if texts:
        return texts
    fallback = escape_rule_tags(_normalize(str(snapshot.get("content") or "")))
    return [fallback] if fallback else []


def pending_rulesets(snapshots: list[Any], state: Mapping[str, Any]) -> tuple[list[Any], dict[str, Any]]:
    """返回 (仍需下发的作用域快照, 全部已送达时要写回 state 的放行记录)。"""
    known = {str(item) for item in state.get(DELIVERED_RULESETS_KEY) or ()}
    messages = state.get("messages")
    if messages is None:
        # 执行前复核拿到的是运行时元数据，没有消息可查，只认本轮已放行过的规则集。
        pending = [snapshot for snapshot in snapshots if str(snapshot.get("ruleset_fingerprint") or "") not in known]
    else:
        pending = undelivered_snapshots(snapshots, messages)
    if pending:
        return pending, {}
    fingerprints = {str(snapshot.get("ruleset_fingerprint") or "") for snapshot in snapshots}
    return [], {DELIVERED_RULESETS_KEY: sorted(known | fingerprints)}


def delivered_rulesets_reset() -> dict[str, Any]:
    """压缩换掉消息后放行记录的更新：清空。

    放行记录只说明「曾经」送达过。规则块随前缀压进摘要后，执行前复核（没有消息可查）不能再据此放行；
    仍留在换入尾部里的块，下一次带消息的预检会按消息内容重新记上，代价至多是一次多余的刷新。
    """
    return {DELIVERED_RULESETS_KEY: []}


def undelivered_snapshots(snapshots: list[Any], messages: Iterable[Any]) -> list[Any]:
    """还没有在上下文里完整送达过的作用域快照；没有规则正文的作用域视为已送达。"""
    blocks = delivered_rule_blocks(messages)
    return [
        snapshot
        for snapshot in snapshots
        if not all(any(text in block for block in blocks) for text in _rule_texts(snapshot))
    ]
