//! CLI 这条线按名解析可执行文件：查找规则沿用 [`resolve_executable`]，命中后把文件名换成磁盘上的真实名字。
//!
//! [`resolve_executable`] 把 PATHEXT 里的扩展名原样拼到命令名后面，PATHEXT 默认是大写，于是磁盘上的
//! `foo.exe` 会被记成 `foo.EXE`。CLI 的登记表、能力页显示、旧位置判定都直接用这个路径，所以要换成真实名字。
//! MCP 不走这里：它的启动指纹按解析出的路径原文计算，跟着改会让已信任的服务器在升级后全部要重新确认
//! （见 docs/mode/本地CLI安装落点与按名调用.md）。

use crate::mcp::client::launch::resolve_executable;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// 与 [`resolve_executable`] 相同的查找规则；命中后文件名换成磁盘上的真实名字。
pub fn resolve_executable_on_disk(
    command: &str,
    path_var: Option<&str>,
    pathext: Option<&str>,
) -> Option<PathBuf> {
    resolve_executable(command, path_var, pathext).map(with_disk_file_name)
}

/// 把 `path` 的文件名换成磁盘上的真实名字；查不到（文件已不在、非 Windows）时原样返回。
pub fn with_disk_file_name(path: PathBuf) -> PathBuf {
    match disk_file_name(&path) {
        Some(name) => path.with_file_name(name),
        None => path,
    }
}

/// 取 FindFirstFileW 返回的名字，而不是逐项比较目录条目：大小写按文件系统自己的规则（含非 ASCII）匹配，
/// 也不用为 System32 这类大目录整个枚举一遍。调用方传入的都是刚确认存在的文件，路径里不会有通配符。
#[cfg(windows)]
fn disk_file_name(path: &Path) -> Option<OsString> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::Storage::FileSystem::{FindClose, FindFirstFileW, WIN32_FIND_DATAW};

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut data = WIN32_FIND_DATAW::default();
    // SAFETY: `wide` 以 NUL 结尾且在调用期间存活；`data` 是可写的本地变量。
    let handle = unsafe { FindFirstFileW(wide.as_ptr(), &mut data) };
    if handle == INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: `handle` 是 FindFirstFileW 刚返回的有效查找句柄，只关闭这一次。
    unsafe { FindClose(handle) };
    let name = &data.cFileName;
    let len = name
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(name.len());
    (len > 0).then(|| OsString::from_wide(&name[..len]))
}

#[cfg(not(windows))]
fn disk_file_name(_path: &Path) -> Option<OsString> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 磁盘上的文件名（大小写混合）、按名查找用的命令名、大写的 PATHEXT。
    #[cfg(windows)]
    const DISK_FILE: &str = "Foo.Exe";
    const COMMAND: &str = "foo";
    const UPPER_PATHEXT: &str = ".EXE;.CMD";
    /// 底层函数拼出来的名字：命令名 + PATHEXT 原文。
    const RAW_FILE: &str = "foo.EXE";

    #[cfg(windows)]
    #[test]
    fn mixed_case_file_comes_back_with_its_on_disk_name() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::write(dir.path().join(DISK_FILE), b"x").expect("write");
        let path_var = dir.path().display().to_string();
        let found =
            resolve_executable_on_disk(COMMAND, Some(path_var.as_str()), Some(UPPER_PATHEXT));
        assert_eq!(found, Some(dir.path().join(DISK_FILE)));

        let typed = dir
            .path()
            .join(DISK_FILE.to_uppercase())
            .display()
            .to_string();
        let found = resolve_executable_on_disk(&typed, None, Some(UPPER_PATHEXT));
        assert_eq!(found, Some(dir.path().join(DISK_FILE)));

        // 底层函数行为不变（MCP 启动指纹依赖它的原文输出）。
        let raw = resolve_executable(COMMAND, Some(path_var.as_str()), Some(UPPER_PATHEXT));
        assert_eq!(raw, Some(dir.path().join(RAW_FILE)));
    }

    #[test]
    fn missing_files_are_left_as_they_are() {
        let dir = tempfile::tempdir().expect("dir");
        let path_var = dir.path().display().to_string();
        let found =
            resolve_executable_on_disk(COMMAND, Some(path_var.as_str()), Some(UPPER_PATHEXT));
        assert_eq!(found, None);
        let gone = dir.path().join(RAW_FILE);
        assert_eq!(with_disk_file_name(gone.clone()), gone);
    }
}
