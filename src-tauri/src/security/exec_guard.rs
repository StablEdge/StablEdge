//! 系统打开前的可执行文件拦截。
//!
//! `fs_open_path` / `agent_output_open` / `office_open_external` 都把路径交给系统
//! 默认程序（ShellExecute / `open`）。可执行文件、脚本、快捷方式经这条路会直接运行，
//! 所以宿主统一兜底拦截，不依赖前端判断。前端类型注册表的 `dangerous` 特性
//! （`src/components/editor/fileTypes.ts`）与本清单由一致性测试锁定。

use crate::commands::error::SerializableError;
use std::path::Path;

/// 系统打开被拦截：目标是可执行文件 / 脚本 / 快捷方式。前端改为提示「在资源管理器中显示」。
pub const FS_OPEN_EXECUTABLE_BLOCKED: &str = "FS_OPEN_EXECUTABLE_BLOCKED";

/// 系统打开会执行代码的扩展名（小写、不含点）。
pub const EXECUTABLE_EXTENSIONS: &[&str] = &[
    "exe",
    "msi",
    "msp",
    "com",
    "scr",
    "pif",
    "cpl",
    "hta",
    "jar",
    "lnk",
    "url",
    "app",
    "dll",
    "sys",
    "appx",
    "msix",
    "msixbundle",
    "appinstaller",
    "application",
    "gadget",
    "inf",
    "scf",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "reg",
    "sh",
    "bash",
    "zsh",
    "command",
    "py",
    "pyw",
];

/// 技能包安装预检的「可执行内容」风险扩展名：原生程序与 shell 脚本。
/// 不含 js / py 等常见脚本源码，否则几乎所有技能包都会被标风险。
pub const SKILL_RISK_EXTENSIONS: &[&str] = &["exe", "dll", "bat", "cmd", "ps1", "sh"];

/// Windows 打开文件时会忽略文件名末尾的点和空格，并把 `:` 之后视为备用数据流；
/// 取扩展名前先按同样规则规整，避免 `a.exe.`、`a.exe::$DATA` 绕过。
pub fn normalized_extension(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_string_lossy();
    let name = name.split(':').next().unwrap_or_default();
    let name = name.trim_end_matches(['.', ' ']);
    let (_, ext) = name.rsplit_once('.')?;
    Some(ext.to_ascii_lowercase())
}

pub fn is_executable_extension(ext: &str) -> bool {
    EXECUTABLE_EXTENSIONS
        .iter()
        .any(|blocked| ext.eq_ignore_ascii_case(blocked))
}

#[cfg(unix)]
fn has_exec_bit(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    const ANY_EXEC_BITS: u32 = 0o111;
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.permissions().mode() & ANY_EXEC_BITS != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn has_exec_bit(_path: &Path) -> bool {
    false
}

/// 系统打开该路径是否会执行代码。目录只拦 `.app` 程序包（其余目录打开的是文件管理器）。
pub fn is_blocked_for_system_open(path: &Path) -> bool {
    let ext = normalized_extension(path);
    if path.is_dir() {
        return ext.is_some_and(|e| e == "app");
    }
    ext.is_some_and(|e| is_executable_extension(&e)) || has_exec_bit(path)
}

/// 交给系统默认程序打开前的检查；命中返回 [`FS_OPEN_EXECUTABLE_BLOCKED`]。
pub fn ensure_system_openable(op: &'static str, path: &Path) -> Result<(), SerializableError> {
    if is_blocked_for_system_open(path) {
        return Err(SerializableError::new(
            FS_OPEN_EXECUTABLE_BLOCKED,
            format!("{op}: executable files cannot be opened by the system default app"),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_executables_and_scripts() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "setup.EXE",
            "run.bat",
            "x.ps1",
            "link.lnk",
            "a.vbs",
            "inst.msi",
            "t.py",
        ] {
            let p = dir.path().join(name);
            std::fs::write(&p, b"x").unwrap();
            let err = ensure_system_openable("fs_open_path", &p).unwrap_err();
            assert_eq!(err.code, FS_OPEN_EXECUTABLE_BLOCKED, "{name}");
        }
    }

    #[test]
    fn windows_name_tricks_do_not_bypass() {
        for name in ["a.exe.", "a.exe . ", "a.exe::$DATA", "a.txt.bat"] {
            assert!(is_blocked_for_system_open(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn documents_and_folders_pass() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["report.docx", "a.pdf", "notes.md", "README"] {
            let p = dir.path().join(name);
            std::fs::write(&p, b"x").unwrap();
            assert!(ensure_system_openable("fs_open_path", &p).is_ok(), "{name}");
        }
        assert!(ensure_system_openable("fs_open_path", dir.path()).is_ok());
    }

    #[test]
    fn app_bundle_directory_is_blocked() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Evil.app");
        std::fs::create_dir(&bundle).unwrap();
        assert!(is_blocked_for_system_open(&bundle));
    }

    #[cfg(unix)]
    #[test]
    fn unix_exec_bit_without_extension_is_blocked() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("tool");
        std::fs::write(&p, b"#!/bin/sh").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(is_blocked_for_system_open(&p));
    }

    #[test]
    fn skill_risk_list_is_a_subset() {
        for ext in SKILL_RISK_EXTENSIONS {
            assert!(is_executable_extension(ext), "{ext}");
        }
    }
}
