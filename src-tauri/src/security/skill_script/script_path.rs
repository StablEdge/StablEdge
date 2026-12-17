//! Skill 脚本的相对路径规则：必须在 `scripts/` 下、只用 `/`、不含盘符和 `.` / `..` 段。
//!
//! 本地 Skill 与团队版 sealed Skill 两条路径共用；放在这里而不是企业 Skill 模块里，
//! Me 不编企业 Skill 模块也能校验本地脚本路径。

/// 脚本相对路径的固定前缀。
#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) const SCRIPTS_PREFIX: &str = "scripts/";

#[cfg_attr(feature = "me", allow(dead_code))]
pub(crate) fn is_valid_script_path(path: &str) -> bool {
    path.starts_with(SCRIPTS_PREFIX)
        && path.len() > SCRIPTS_PREFIX.len()
        && !path.contains('\\')
        && !path.contains(':')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

#[cfg(test)]
mod tests {
    use super::is_valid_script_path;

    #[test]
    fn accepts_only_plain_paths_under_scripts() {
        assert!(is_valid_script_path("scripts/run.py"));
        assert!(is_valid_script_path("scripts/sub/run.sh"));
        assert!(!is_valid_script_path("scripts/"));
        assert!(!is_valid_script_path("run.py"));
        assert!(!is_valid_script_path("scripts/../run.py"));
        assert!(!is_valid_script_path("scripts//run.py"));
        assert!(!is_valid_script_path("scripts\\run.py"));
        assert!(!is_valid_script_path("scripts/c:run.py"));
    }
}
