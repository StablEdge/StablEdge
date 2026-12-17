//! 命令名：帮助、`--version` 和改名提示里用的名字。
//!
//! 按启动时的 argv[0] 取文件名（Windows 去掉 `.exe`），取不到时用本形态的 [`CLI_NAME`]。
//! 不用 `current_exe()`：Linux 图形包的旧名别名是 `exec -a stabledge /usr/bin/se` 包装脚本，
//! `current_exe()` 解析出来仍是 `se`，只有 argv[0] 还是用户敲的旧名。

use std::ffi::OsStr;
use std::path::Path;

use super::Package;
use crate::flavor::{CLI_LEGACY_ALIASES, CLI_NAME};

/// 这次启动用的命令名。
pub fn invoked() -> String {
    std::env::args_os()
        .next()
        .as_deref()
        .and_then(stem)
        .unwrap_or_else(|| CLI_NAME.to_string())
}

/// 帮助里报给用户的命令名（Me 终端版对齐稿 §7.1，CLI 会话 12-16 已对齐）：图形包照旧用 [`invoked`]；
/// 纯终端包在 Me 下是 [`CLI_NAME`]（`seme`）——npm 垫片和图形包转交过来的进程 argv[0] 都是
/// `stabledge-tui`，Windows 又设不了 arg0；团队版照旧用 [`invoked`]。
pub fn display(package: Package) -> String {
    match package {
        Package::Terminal if cfg!(feature = "me") => CLI_NAME.to_string(),
        _ => invoked(),
    }
}

fn stem(arg0: &OsStr) -> Option<String> {
    let name = Path::new(arg0).file_stem()?.to_str()?;
    (!name.is_empty()).then(|| name.to_string())
}

/// 是不是要停用的旧名（Windows 文件名不分大小写）。
pub fn is_legacy_alias(program: &str) -> bool {
    CLI_LEGACY_ALIASES
        .iter()
        .any(|alias| alias.eq_ignore_ascii_case(program))
}

/// 用旧名启动时往 stderr 提示一行改名。stdout 不动：`exec` 的结果和 ACP 消息都在 stdout 上。
/// 调用方负责跳过 `acp`（IDE 会把 stderr 当日志）和安装器用的 `__path`。
pub fn warn_if_legacy(program: &str) {
    if is_legacy_alias(program) {
        eprintln!("{}", t!("tui:cli.renamed", old = program, new = CLI_NAME));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stem_drops_directory_and_extension() {
        assert_eq!(stem(OsStr::new("/usr/bin/se")).as_deref(), Some("se"));
        assert_eq!(stem(OsStr::new("stabledge")).as_deref(), Some("stabledge"));
        assert_eq!(stem(OsStr::new("se.exe")).as_deref(), Some("se"));
        assert_eq!(stem(OsStr::new("")), None);
    }

    #[cfg(windows)]
    #[test]
    fn stem_handles_windows_paths() {
        let arg0 = OsStr::new(r"C:\Users\a\AppData\Local\StablEdge\bin\STABLEDGE.EXE");
        assert_eq!(stem(arg0).as_deref(), Some("STABLEDGE"));
    }

    #[test]
    fn the_terminal_package_shows_seme_under_me() {
        if cfg!(feature = "me") {
            assert_eq!(display(Package::Terminal), CLI_NAME);
        } else {
            assert_eq!(display(Package::Terminal), invoked());
        }
        assert_eq!(display(Package::Gui), invoked());
    }

    #[test]
    fn only_listed_old_names_are_legacy() {
        assert!(!is_legacy_alias(CLI_NAME));
        assert!(!is_legacy_alias("stabledge-tui"));
        for alias in CLI_LEGACY_ALIASES {
            assert!(is_legacy_alias(alias));
            assert!(is_legacy_alias(&alias.to_ascii_uppercase()));
        }
    }
}
