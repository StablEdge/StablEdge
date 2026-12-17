"""专注模式下的高危命令确认。

专注模式里 agent 可以在用户交给它的终端（常常是 SSH 连着的生产机）里直接执行修复。
删数据、停服务、关机、改防火墙这类命令一旦敲错没法撤回，所以无论「Agent 执行安全确认」
开没开，都逐次弹卡让用户点头，不能「本轮都允许」。只看专注对话里的 terminal
execute / write，其它模式不受影响。
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from app.agent.services.tool_protocol import TERMINAL_TOOL, canonical_tool_identity

#: tool_node 写进 metadata 的专注标记。
FOCUS_MODE_METADATA_KEY = "focus_mode"
#: 专注对话绑了远程投送。
FOCUS_REMOTE_METADATA_KEY = "focus_remote"
#: 远端确认码的有效期；确认卡要等到它过期，否则对面回码时卡已经超时。
FOCUS_REMOTE_CONFIRM_SECONDS = 300

_HIGH_RISK_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (label, re.compile(pattern, re.IGNORECASE))
    for label, pattern in (
        ("删除文件", r"\brm\s+(-[a-z]*[rf][a-z]*\s+)+|\brmdir\b|\bdel\s+/[sq]|\brd\s+/s|\bremove-item\b[^\n]*-recurse"),
        ("格式化 / 抹盘", r"\bmkfs(\.\w+)?\b|\bformat\s+[a-z]:|\bdd\s+[^\n]*\bof=|\bwipefs\b|\bshred\b"),
        ("关机 / 重启", r"\b(shutdown|reboot|poweroff|halt)\b|\binit\s+[06]\b|\b(stop|restart)-computer\b"),
        (
            "停止 / 重启服务",
            r"\bsystemctl\s+(stop|restart|disable|mask|kill)\b|\bservice\s+\S+\s+(stop|restart)\b"
            r"|\b(stop|restart)-service\b|\bsc(\.exe)?\s+(stop|delete)\b",
        ),
        ("结束进程", r"\bkill\s+-9\b|\bkill(all)?\s+-(kill|9)\b|\bpkill\b|\bkillall\b|\btaskkill\b|\bstop-process\b"),
        (
            "改防火墙 / 网络",
            r"\biptables\b|\bnft\s|\bufw\s+(deny|reset|disable|delete)\b|\bfirewall-cmd\b"
            r"|\bnetsh\s+(advfirewall|interface)\b|\b(set|remove|new)-netfirewall",
        ),
        (
            "删改数据库",
            r"\bdrop\s+(table|database|schema|index)\b|\btruncate\s+(table\s+)?\w|\bdelete\s+from\b"
            r"|\bflushall\b|\bflushdb\b|\bdropdatabase\b",
        ),
        ("改权限 / 账号", r"\bchmod\s+-r\b|\bchown\s+-r\b|\buserdel\b|\bpasswd\b|\bvisudo\b|\bcrontab\s+-r\b"),
        (
            "删容器 / 集群资源",
            r"\bdocker\s+(rm|rmi|system\s+prune|volume\s+rm|compose\s+down)\b|\bkubectl\s+(delete|drain|scale)\b"
            r"|\bhelm\s+(uninstall|delete)\b",
        ),
        ("改写仓库历史", r"\bgit\s+(push\s+[^\n]*(--force|-f\b)|reset\s+--hard|clean\s+-[a-z]*f)"),
        ("挂载 / 分区", r"\b(u?mount)\b|\bfdisk\b|\bparted\b|\blvremove\b"),
    )
)


def high_risk_reason(command: str) -> str:
    """命中时返回高危类别（给确认卡看），否则空串。"""
    if not command:
        return ""
    for label, pattern in _HIGH_RISK_PATTERNS:
        if pattern.search(command):
            return label
    return ""


def terminal_command_text(tool_name: str, tool_input: Mapping[str, Any] | None) -> str:
    """terminal execute 的命令或 write 的输入；不是这两种返回空串。"""
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    if canonical_name != TERMINAL_TOOL or not tool_input:
        return ""
    if action == "execute":
        return str(tool_input.get("command") or "")
    if action == "write":
        return str(tool_input.get("input") or "")
    return ""


def focus_risk_reason(tool_name: str, tool_input: Mapping[str, Any] | None, metadata: Mapping[str, Any]) -> str:
    """专注对话里的高危终端命令返回类别，否则空串。"""
    if not metadata.get(FOCUS_MODE_METADATA_KEY):
        return ""
    return high_risk_reason(terminal_command_text(tool_name, tool_input))


def focus_confirm_timeout(timeout_seconds: int, metadata: Mapping[str, Any]) -> int:
    """高危确认卡的超时：绑了远程投送时至少等到确认码过期。"""
    if metadata.get(FOCUS_REMOTE_METADATA_KEY):
        return max(timeout_seconds, FOCUS_REMOTE_CONFIRM_SECONDS)
    return timeout_seconds
