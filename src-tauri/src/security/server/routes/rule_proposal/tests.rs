use super::*;
use crate::security::rule_proposal::constants::{TARGET_KIND_AGENTS, TARGET_KIND_OVERRIDE};
use tempfile::tempdir;

#[test]
fn proposal_target_accepts_root_nested_and_override() {
    for target in [
        "AGENTS.md",
        "AGENTS.override.md",
        "services/api/AGENTS.md",
        "services/api/AGENTS.override.md",
    ] {
        assert_eq!(normalize_target(target).unwrap(), target);
    }
}

#[test]
fn proposal_target_rejects_escape_absolute_alias_and_legacy() {
    for target in [
        "../AGENTS.md",
        "/srv/repo/AGENTS.md",
        r"C:\repo\AGENTS.md",
        "member:/AGENTS.md",
        "services//AGENTS.md",
        "services/AGENT.md",
        ".git/AGENTS.md",
    ] {
        assert!(normalize_target(target)
            .unwrap_err()
            .starts_with(ERROR_SCOPE_INVALID));
    }
}

#[test]
fn impact_metadata_reports_override_and_legacy_replacement() {
    let root = tempdir().unwrap();
    let nested = root.path().join("services/api");
    std::fs::create_dir_all(&nested).unwrap();
    std::fs::write(nested.join("AGENTS.md"), "standard").unwrap();
    // 已退役的旧名不再是规则文件，不出现在「将替代」列表里。
    std::fs::write(nested.join("AGENT.md"), "retired").unwrap();
    std::fs::create_dir_all(root.path().join(".stabledge")).unwrap();
    std::fs::write(root.path().join(".stabledge/agent.md"), "retired").unwrap();

    let (override_impact, legacy) =
        local_impacts(root.path(), "services/api", TARGET_KIND_OVERRIDE);
    assert!(override_impact);
    assert!(legacy.is_empty(), "{legacy:?}");

    let (standard_impact, _) = local_impacts(root.path(), "services/api", TARGET_KIND_AGENTS);
    assert!(!standard_impact);
    let (_, root_legacy) = local_impacts(root.path(), "", TARGET_KIND_AGENTS);
    assert!(root_legacy.is_empty(), "{root_legacy:?}");
}

#[test]
fn impact_metadata_matches_rule_names_case_insensitively() {
    let root = tempdir().unwrap();
    std::fs::create_dir_all(root.path().join(".stabledge")).unwrap();
    std::fs::write(root.path().join("agents.md"), "lower").unwrap();
    std::fs::write(root.path().join(".stabledge/agents.md"), "legacy dir").unwrap();

    let (override_impact, legacy) = local_impacts(root.path(), "", TARGET_KIND_OVERRIDE);
    assert!(override_impact);
    assert!(legacy.contains(&".stabledge/agents.md".to_string()));
    // 不区分大小写的文件系统上 `agents.md` 就是 `AGENTS.md` 本身，写入即覆盖，不算替代旧文件。
    let replaced_lower = legacy.contains(&"agents.md".to_string());
    assert_eq!(replaced_lower, !root.path().join("AGENTS.md").is_file());
}
