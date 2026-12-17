//! 项目规则文件名识别：加载、写保护、shell 拦截与规则管理共用。
//!
//! 只认 [`FORMAL_FILE_NAMES`]，按 ASCII 大小写不敏感比较：Windows 与 macOS 默认文件系统
//! 不区分大小写，区分大小写的远端也按同一口径识别（`agents.md` 等同 `AGENTS.md`）。

use super::constants::{FORMAL_FILE_NAMES, RETIRED_FILE_NAME};
use std::path::Path;

/// 文件名在同目录生效优先级中的位置；不是项目规则文件名时为 `None`。
pub fn formal_rank(name: &str) -> Option<usize> {
    FORMAL_FILE_NAMES
        .iter()
        .position(|candidate| name.eq_ignore_ascii_case(candidate))
}

/// 已退役的旧名（`AGENT.md` / `agent.md`）：不再是规则文件，只用于规则管理页的改名提示。
pub fn is_retired_name(name: &str) -> bool {
    name.eq_ignore_ascii_case(RETIRED_FILE_NAME)
}

/// 目录项中与 `canonical` 不区分大小写同名的文件名：规范拼写在前，其余按字典序。
pub fn matching_names<'a>(names: &'a [String], canonical: &str) -> Vec<&'a str> {
    let mut found = names
        .iter()
        .map(String::as_str)
        .filter(|name| name.eq_ignore_ascii_case(canonical))
        .collect::<Vec<_>>();
    found.sort_by_key(|name| (*name != canonical, *name));
    found
}

/// 与 `canonical` 不区分大小写同名、但不是规范拼写的目录项（如区分大小写文件系统里的
/// `agents.md`）：规范文件写入后会取代它们生效。
pub fn variant_names<'a>(names: &'a [String], canonical: &str) -> Vec<&'a str> {
    let mut found = matching_names(names, canonical);
    found.retain(|name| *name != canonical);
    found
}

/// 路径的文件名是否是项目规则文件（任意目录层级，大小写不敏感）。
pub fn is_project_instructions_path(path: &str) -> bool {
    let normalized = path.replace('\\', "/");
    Path::new(&normalized)
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| formal_rank(name).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retired_and_unrelated_names_are_writable() {
        for path in [
            "agent.md",
            "AGENT.md",
            "agents.md.bak",
            "docs/api/management/agent.md",
            ".stabledge/agent.md",
            "rules.md",
        ] {
            assert!(!is_project_instructions_path(path), "{path}");
        }
        assert!(is_retired_name("agent.md"));
        assert!(is_retired_name("AGENT.md"));
        assert!(!is_retired_name("agents.md"));
    }

    #[test]
    fn formal_names_are_protected_in_any_case_and_directory() {
        for path in [
            "AGENTS.md",
            "./agents.md",
            r"C:\repo\AGENTS.md",
            "docs/AGENTS.md",
            "docs/agents.md",
            "AGENTS.override.md",
            "services/api/agents.OVERRIDE.md",
            ".stabledge/AGENTS.md",
        ] {
            assert!(is_project_instructions_path(path), "{path}");
        }
    }

    #[test]
    fn rank_follows_override_first_priority_and_canonical_spelling_sorts_first() {
        assert_eq!(formal_rank("agents.override.md"), Some(0));
        assert_eq!(formal_rank("Agents.md"), Some(1));
        assert_eq!(formal_rank("AGENT.md"), None);
        let names = ["b/agents.md", "agents.md", "AGENTS.md", "Agents.md"].map(String::from);
        assert_eq!(
            matching_names(&names, "AGENTS.md"),
            ["AGENTS.md", "Agents.md", "agents.md"]
        );
    }
}
