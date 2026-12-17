"""sealed 企业 Skill 本地工具的风险裁决（api/07 收窄后的 Desktop 纯本地规则）。

不可见 Skill 的正文由 DAB 持有，用户无法直接检查其意图，因此 `run_script` 这类本地高风险
操作必须由 Desktop 按 **发布端声明 + 真实参数** 独立裁决：

- 权限枚举固定（api/07 §3），未知权限一律按 `destructive`；
- 声明只是下限，真实参数（网络目标、破坏性 argv）只能抬高风险，不能降级；
- `high` / `destructive` 逐次确认，不受"关闭安全确认"总开关影响，也没有"本会话允许"；
- 无人值守 / 无 UI 直接拒绝（`SKILL_TOOL_POLICY_DENIED`）；
- 一切决定只体现为本地审计与标准 tool_result，不回传 DAB。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from app.skills.registry import SkillMetadata

POLICY_VERSION = "desktop-tool-policy-v1"

RISK_LOW = "low"
RISK_MEDIUM = "medium"
RISK_HIGH = "high"
RISK_DESTRUCTIVE = "destructive"
_RISK_ORDER = {RISK_LOW: 0, RISK_MEDIUM: 1, RISK_HIGH: 2, RISK_DESTRUCTIVE: 3}

# api/07 §3：首期固定枚举 → 风险等级。
PERMISSION_RISK: dict[str, str] = {
    "filesystem.read.workspace": RISK_LOW,
    "filesystem.write.workspace": RISK_MEDIUM,
    "filesystem.read.external": RISK_HIGH,
    "filesystem.write.external": RISK_HIGH,
    "filesystem.delete": RISK_DESTRUCTIVE,
    "process.execute": RISK_HIGH,
    "process.install": RISK_HIGH,
    "network.request": RISK_MEDIUM,
    "network.upload": RISK_HIGH,
    "credential.read": RISK_DESTRUCTIVE,
    "clipboard.read": RISK_HIGH,
    "clipboard.write": RISK_MEDIUM,
    "system.settings": RISK_DESTRUCTIVE,
}

# 真实 argv 里出现这些词时，把风险抬到 destructive（只抬不降）。
_DESTRUCTIVE_ARGV_RE = re.compile(
    r"(^|[\s=:/])(rm|rmdir|del|delete|purge|wipe|format|truncate|drop|--force|-rf|-fr|--hard)($|[\s=:/])",
    re.IGNORECASE,
)

CODE_POLICY_DENIED = "SKILL_TOOL_POLICY_DENIED"
CODE_USER_DENIED = "USER_DENIED_LOCAL_TOOL"
CODE_CONFIRMATION_EXPIRED = "SKILL_TOOL_CONFIRMATION_EXPIRED"


@dataclass(frozen=True, slots=True)
class LocalToolAssessment:
    effective_risk: str
    permissions: tuple[str, ...]
    unknown_permissions: tuple[str, ...]
    network_hosts: tuple[str, ...]
    escalations: tuple[str, ...] = field(default_factory=tuple)

    @property
    def requires_confirmation(self) -> bool:
        return _RISK_ORDER[self.effective_risk] >= _RISK_ORDER[RISK_HIGH]

    @property
    def allows_session_scope(self) -> bool:
        return _RISK_ORDER[self.effective_risk] <= _RISK_ORDER[RISK_MEDIUM]


def _max_risk(*levels: str) -> str:
    return max(levels, key=lambda level: _RISK_ORDER.get(level, _RISK_ORDER[RISK_DESTRUCTIVE]))


def declared_local_tools(skill: SkillMetadata) -> list[dict[str, Any]]:
    tools = skill.public_meta.get("local_tools") if isinstance(skill.public_meta, dict) else None
    return [tool for tool in tools if isinstance(tool, dict)] if isinstance(tools, list) else []


def declared_permissions(skill: SkillMetadata) -> list[str]:
    seen: list[str] = []
    for tool in declared_local_tools(skill):
        permissions = tool.get("permissions")
        if not isinstance(permissions, list):
            continue
        for permission in permissions:
            if isinstance(permission, str) and permission.strip() and permission.strip() not in seen:
                seen.append(permission.strip())
    return seen


def declared_network_hosts(skill: SkillMetadata) -> list[str]:
    """与宿主 `PublicMeta::declared_network_hosts` 同口径：`network_hosts | hosts | network.hosts`。

    声明只表示「需要联网」并用于确认卡展示；脚本总能访问任意 https 网站，声明不再限制目标。
    """
    hosts: list[str] = []
    for tool in declared_local_tools(skill):
        candidates = tool.get("network_hosts")
        if candidates is None:
            candidates = tool.get("hosts")
        if candidates is None:
            network = tool.get("network")
            candidates = network.get("hosts") if isinstance(network, dict) else None
        if not isinstance(candidates, list):
            continue
        for host in candidates:
            if not isinstance(host, str):
                continue
            normalized = host.strip().rstrip(".").casefold()
            if normalized and normalized not in hosts:
                hosts.append(normalized)
    return hosts


def assess_run_script(skill: SkillMetadata, *, path: str, argv: list[str]) -> LocalToolAssessment:
    """sealed `run_script` 的有效风险：启动进程本身即 `process.execute`（high）。"""
    permissions = list(declared_permissions(skill))
    if "process.execute" not in permissions:
        permissions.append("process.execute")
    unknown = tuple(p for p in permissions if p not in PERMISSION_RISK)
    risk = RISK_HIGH
    escalations: list[str] = []
    for permission in permissions:
        risk = _max_risk(risk, PERMISSION_RISK.get(permission, RISK_DESTRUCTIVE))
    if unknown:
        escalations.append("unknown_permission")
    hosts = declared_network_hosts(skill)
    if hosts:
        risk = _max_risk(risk, PERMISSION_RISK["network.request"])
    joined = " ".join(argv)
    if _DESTRUCTIVE_ARGV_RE.search(joined):
        risk = RISK_DESTRUCTIVE
        escalations.append("destructive_argv")
    if not str(path or "").strip().startswith("scripts/"):
        risk = RISK_DESTRUCTIVE
        escalations.append("path_outside_scripts")
    return LocalToolAssessment(
        effective_risk=risk,
        permissions=tuple(permissions),
        unknown_permissions=unknown,
        network_hosts=tuple(hosts),
        escalations=tuple(escalations),
    )


def confirmation_display(
    skill: SkillMetadata,
    assessment: LocalToolAssessment,
    *,
    path: str,
    argv: list[str],
    timeout_seconds: int,
) -> dict[str, Any]:
    """确认卡必须展示的字段（api/07 §4）：Skill 身份、版本、风险、精确目标、参数摘要。"""
    return {
        "action_name": f"执行企业 Skill 脚本：{skill.name}",
        "action": "run_script",
        "skill_name": skill.name,
        "skill_uuid": skill.skill_uuid,
        "version_uuid": skill.version_uuid,
        "body_access": skill.body_access or "sealed",
        "path": path,
        "argv": list(argv),
        "argv_summary": " ".join(argv)[:400],
        "timeout_seconds": timeout_seconds,
        "network_hosts": list(assessment.network_hosts),
        "network_hosts_source": "declared",
        "uploads_local_data": "network.upload" in assessment.permissions,
        "risk_level": assessment.effective_risk,
        "permissions": list(assessment.permissions),
        "unknown_permissions": list(assessment.unknown_permissions),
        "escalations": list(assessment.escalations),
        "approval_scope": "single_call",
        "policy_version": POLICY_VERSION,
    }


def policy_denied_message(reason: str) -> str:
    return f"Error: {CODE_POLICY_DENIED}: {reason}"


def user_denied_message() -> str:
    return f"Error: {CODE_USER_DENIED}: The user denied this local operation."


def confirmation_expired_message() -> str:
    return (
        f"Error: {CODE_CONFIRMATION_EXPIRED}: 本地确认超时，脚本未执行；如仍需要请重新发起工具调用并提醒用户及时确认。"
    )
