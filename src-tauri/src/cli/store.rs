//! 登记表 `<user_root>/cli_tools.json` 的读写：整表读、整表原子写（tmp + rename），不进 user.db。
//!
//! 写操作由 [`write_lock`] 串行化（读改写之间不让别的写插进来）；读不加锁，原子替换保证读到的总是完整文件。

use super::codes::{CliError, CliResult};
use super::constants::CLI_TOOLS_FILE_NAME;
use super::types::CliToolEntry;
use crate::runtime_path::{is_in_bundled_runtime, registered_resource_dir};
use crate::storage::json_store::{read_json_vec, write_json_pretty};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

static WRITE_LOCK: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(tokio::sync::Mutex::default);

/// 登记表的全部写入口共用的锁；持有期间完成「读 → 改 → 写」。
pub async fn write_lock() -> tokio::sync::MutexGuard<'static, ()> {
    WRITE_LOCK.lock().await
}

pub fn file_path(user_root: &Path) -> PathBuf {
    user_root.join(CLI_TOOLS_FILE_NAME)
}

/// 文件不存在或为空时是空表；解析失败报错（不静默清空用户的登记）。
/// 读出后按启动时登记的资源目录重新标注 `in_bundled_runtime`（安装目录可能换过，不信文件里的旧值）。
pub fn load(user_root: &Path) -> CliResult<Vec<CliToolEntry>> {
    let mut entries: Vec<CliToolEntry> =
        read_json_vec(&file_path(user_root)).map_err(CliError::storage)?;
    mark_bundled_runtime(&mut entries, registered_resource_dir());
    Ok(entries)
}

/// 标注登记路径落在内置运行时里的条目（旧版 cli_install 的 npm 全局安装会装到那里）。
/// npx 条目的 path 是 npx 本身，不算；资源目录未知（测试、启动早期）时一律为 false。
pub fn mark_bundled_runtime(entries: &mut [CliToolEntry], resource_dir: Option<&Path>) {
    for entry in entries {
        entry.in_bundled_runtime = entry.npx_spec.is_none()
            && resource_dir
                .zip(entry.path.as_deref())
                .is_some_and(|(res, path)| is_in_bundled_runtime(Path::new(path), res));
    }
}

/// 按名称排序后原子写回。
pub fn save(user_root: &Path, entries: &mut [CliToolEntry]) -> CliResult<()> {
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    write_json_pretty(&file_path(user_root), &*entries).map_err(CliError::storage)
}

pub fn find_mut<'a>(
    entries: &'a mut [CliToolEntry],
    name: &str,
) -> CliResult<&'a mut CliToolEntry> {
    entries
        .iter_mut()
        .find(|entry| entry.name == name)
        .ok_or_else(|| CliError::not_found(name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::service::blank_for_tests;
    use crate::runtime_bin::{npm_global_bin_dir, DIR_NODE};

    fn at(name: &str, path: &Path) -> CliToolEntry {
        CliToolEntry {
            path: Some(path.display().to_string()),
            ..blank_for_tests(name)
        }
    }

    /// 装在内置 node 里的有标；装在 npm-global、内置自带命令、npx 条目、没有路径、资源目录未知的无标。
    #[test]
    #[cfg_attr(target_os = "macos", ignore = "Windows 语义：用 C:\\App 盘符路径，Unix 上被当成相对段（保护清单 §51）")]
    fn entries_in_the_bundled_runtime_are_flagged() {
        let (res, user) = (Path::new(r"C:\App"), Path::new(r"D:\data\u1"));
        let node = res.join(DIR_NODE);
        let mut npx = at("say", &node.join("npx.cmd"));
        npx.npx_spec = Some("cowsay@1.6.0".to_owned());
        let mut entries = vec![
            at("tsc", &node.join("tsc.cmd")),
            at("tsc2", &npm_global_bin_dir(user).join("tsc.cmd")),
            at("npm", &node.join("npm.cmd")),
            npx,
            blank_for_tests("bare"),
        ];
        entries[1].in_bundled_runtime = true;
        mark_bundled_runtime(&mut entries, Some(res));
        let flags: Vec<bool> = entries.iter().map(|e| e.in_bundled_runtime).collect();
        assert_eq!(flags, vec![cfg!(windows), false, false, false, false]);
        mark_bundled_runtime(&mut entries, None);
        assert!(entries.iter().all(|e| !e.in_bundled_runtime));
    }

    /// 旧登记表没有这个字段：读出为 false。
    #[test]
    fn old_registry_without_the_flag_still_loads() {
        let dir = tempfile::tempdir().expect("dir");
        let raw = r#"[{"name":"gh","source":"manual","status":"installed"}]"#;
        std::fs::write(file_path(dir.path()), raw).expect("write");
        let entries = load(dir.path()).expect("load");
        assert!(!entries[0].in_bundled_runtime);
    }
}
