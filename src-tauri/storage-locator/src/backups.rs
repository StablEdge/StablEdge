//! 升级前快照的目录形状与保留期（安装器判断「能否回退」用）。
//!
//! 宿主的写入实现在 `src-tauri/src/storage/db/upgrade_backup.rs`，那里的常量是私有的，宿主代码
//! 这次不动，所以在这里另声明一份，由单测读宿主源码逐字比对，任一侧改了没同步就失败。

use std::path::{Path, PathBuf};

/// `<user_root>/upgrade_backups`：每个账号各自一份。
pub const UPGRADE_BACKUPS_DIR: &str = "upgrade_backups";
/// 快照清单：JSON 数组，元素为 `{file, from_version, to_version, created_at_ms, launches}`。
pub const UPGRADE_MANIFEST_FILE: &str = "manifest.json";
/// 新版本成功启动满这么多次，且距生成满 [`UPGRADE_SNAPSHOT_KEEP_MS`] 后，宿主才删快照。
pub const UPGRADE_SNAPSHOT_KEEP_LAUNCHES: u32 = 3;
pub const UPGRADE_SNAPSHOT_KEEP_MS: i64 = 7 * 24 * 60 * 60 * 1000;

pub fn upgrade_backups_dir(user_root: &Path) -> PathBuf {
    user_root.join(UPGRADE_BACKUPS_DIR)
}

/// 宿主给快照起的文件名。安装器用它校验清单里的 `file`：只认按字段重建得出的名字，
/// 被改过的清单无法把恢复引到别的路径。
pub fn upgrade_snapshot_file_name(
    db_file_name: &str,
    from_version: u32,
    to_version: u32,
    created_at_ms: i64,
) -> String {
    format!("{db_file_name}.v{from_version}-to-v{to_version}.{created_at_ms}.bak")
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOST_BACKUP: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../src/storage/db/upgrade_backup.rs"
    ));

    #[test]
    fn matches_host_snapshot_contract() {
        for decl in [
            format!("pub const UPGRADE_BACKUPS_DIR: &str = \"{UPGRADE_BACKUPS_DIR}\";"),
            format!("const MANIFEST_FILE: &str = \"{UPGRADE_MANIFEST_FILE}\";"),
            format!("const KEEP_LAUNCHES: u32 = {UPGRADE_SNAPSHOT_KEEP_LAUNCHES};"),
            "const KEEP_MS: i64 = 7 * 24 * 60 * 60 * 1000;".to_owned(),
        ] {
            assert!(HOST_BACKUP.contains(&decl), "宿主快照契约缺少：{decl}");
        }
        assert_eq!(UPGRADE_SNAPSHOT_KEEP_MS, 604_800_000);
    }

    #[test]
    fn snapshot_name_matches_host_format() {
        let host = "let file = format!(\"{db_file_name}.v{from_version}-to-v{to_version}.{created_at_ms}.bak\");";
        assert!(HOST_BACKUP.contains(host), "宿主快照文件名格式变了");
        assert_eq!(
            upgrade_snapshot_file_name("user.db", 48, 54, 1_700_000_000_000),
            "user.db.v48-to-v54.1700000000000.bak"
        );
    }

    #[test]
    fn backups_dir_is_under_user_root() {
        let root = Path::new("C").join("u");
        assert_eq!(upgrade_backups_dir(&root), root.join("upgrade_backups"));
    }
}
