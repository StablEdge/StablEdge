from app.skills.network_adapters import declared_network_hosts
from app.skills.registry import SkillMetadata


def _skill(frontmatter: dict) -> SkillMetadata:
    return SkillMetadata(
        name="network-fixture",
        description="fixture",
        raw_frontmatter=frontmatter,
    )


def test_network_mapping_adapter() -> None:
    hosts, sources = declared_network_hosts(_skill({"network": {"hosts": ["api.example.com"]}}))
    assert hosts == ["api.example.com"]
    assert sources == ["agent-skills.network"]


def test_permissions_and_flat_adapters_deduplicate() -> None:
    hosts, sources = declared_network_hosts(
        _skill(
            {
                "permissions": {"network": {"domains": ["API.EXAMPLE.COM", "cdn.example.com"]}},
                "allowed-hosts": ["api.example.com"],
            }
        )
    )
    assert hosts == ["api.example.com", "cdn.example.com"]
    assert sources == ["permissions.network", "allowed-hosts"]


def test_unknown_fields_do_not_grant_network() -> None:
    hosts, sources = declared_network_hosts(_skill({"stabledge_magic_network": ["private.local"]}))
    assert hosts == []
    assert sources == []
