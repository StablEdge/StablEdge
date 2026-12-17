"""Non-authoritative adapters for common third-party Skill network hints."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from app.skills.registry import SkillMetadata

NetworkAdapter = Callable[[Mapping[str, Any]], list[str]]


def _string_list(value: Any) -> list[str]:
    if isinstance(value, str):
        return [value.strip()] if value.strip() else []
    if isinstance(value, list):
        return [item.strip() for item in value if isinstance(item, str) and item.strip()]
    return []


def _agent_skills_network(frontmatter: Mapping[str, Any]) -> list[str]:
    network = frontmatter.get("network")
    if isinstance(network, Mapping):
        return _string_list(network.get("hosts") or network.get("domains"))
    return []


def _permissions_network(frontmatter: Mapping[str, Any]) -> list[str]:
    permissions = frontmatter.get("permissions")
    if not isinstance(permissions, Mapping):
        return []
    network = permissions.get("network")
    if isinstance(network, Mapping):
        return _string_list(network.get("hosts") or network.get("domains"))
    return _string_list(network)


def _flat_allowed_hosts(frontmatter: Mapping[str, Any]) -> list[str]:
    return _string_list(frontmatter.get("allowed-hosts") or frontmatter.get("allowed_hosts"))


NETWORK_ADAPTERS: tuple[tuple[str, NetworkAdapter], ...] = (
    ("agent-skills.network", _agent_skills_network),
    ("permissions.network", _permissions_network),
    ("allowed-hosts", _flat_allowed_hosts),
)


def declared_network_hosts(skill: SkillMetadata) -> tuple[list[str], list[str]]:
    """Return de-duplicated candidates and adapter source IDs.

    Hosts are a "needs network" hint for the approval card only; they no longer limit which
    https websites a script can reach.
    """
    hosts: list[str] = []
    sources: list[str] = []
    seen: set[str] = set()
    for source, adapter in NETWORK_ADAPTERS:
        adapted = adapter(skill.raw_frontmatter)
        if adapted:
            sources.append(source)
        for host in adapted:
            normalized = host.casefold().rstrip(".")
            if normalized and normalized not in seen:
                seen.add(normalized)
                hosts.append(normalized)
    return hosts, sources
