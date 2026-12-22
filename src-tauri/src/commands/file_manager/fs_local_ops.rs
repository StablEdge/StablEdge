//! `fs_*` 域的本地 OS 文件系统纯操作层（P2 拆分自 `fs_local.rs`）。
//!
//! `fs_local.rs` 保留命令薄入口与本地 / SFTP 分流；本文件承载可独立单测的
//! 同步实现：目录列举排序、创建 / 删除 / 递归复制、系统资源管理器定位与
//! 文件剪贴板（平台分支）。不含任何 IPC / State 依赖。

use super::types::DirEntry;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

/// 列出目录直接子项并排序（目录优先、名称不区分大小写升序）。
///
/// 坏条目（无法读取 file_type 等）跳过，不整体失败。系统级屏蔽项永不返回：
/// 即便展示其它隐藏文件，也过滤 StablEdge 内部目录、Git 元数据目录，以及
/// Office/WPS 临时锁文件（`~$*`）。
pub(super) fn read_dir_sorted(path: &str) -> std::io::Result<Vec<DirEntry>> {
    let mut entries: Vec<DirEntry> = Vec::new();
    for item in std::fs::read_dir(path)? {
        let item = match item {
            Ok(it) => it,
            Err(_) => continue,
        };
        let file_type = match item.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        let name = item.file_name().to_string_lossy().to_string();
        if is_hidden_system_entry(&name) {
            continue;
        }
        entries.push(DirEntry {
            name,
            path: item.path().to_string_lossy().to_string(),
            is_dir: file_type.is_dir(),
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

fn is_hidden_system_entry(name: &str) -> bool {
    use crate::storage::db::constants::SYSTEM_HIDDEN_ENTRIES;
    SYSTEM_HIDDEN_ENTRIES.contains(&name) || name == ".git" || name.starts_with("~$")
}

pub(super) fn create_file(path: &str) -> std::io::Result<()> {
    use std::fs::OpenOptions;
    OpenOptions::new().write(true).create_new(true).open(path)?;
    Ok(())
}

pub(super) fn delete_path(path: &str) -> std::io::Result<()> {
    let p = Path::new(path);
    if p.is_dir() {
        std::fs::remove_dir_all(p)
    } else {
        std::fs::remove_file(p)
    }
}

/// 把 `src`（文件或目录）复制进 `dest_dir`，返回去重后的最终路径。
pub(super) fn copy_into(src: &str, dest_dir: &str) -> std::io::Result<PathBuf> {
    let src_path = Path::new(src);
    let file_name = src_path
        .file_name()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "源路径无文件名"))?;
    let dest = unique_dest(Path::new(dest_dir), file_name);
    if src_path.is_dir() {
        copy_dir_recursive(src_path, &dest)?;
    } else {
        std::fs::copy(src_path, &dest)?;
    }
    Ok(dest)
}

/// 在 `dir` 下为 `name` 生成不冲突的目标路径：已存在则按 `stem (n).ext` 递增。
fn unique_dest(dir: &Path, name: &OsStr) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let name_str = name.to_string_lossy();
    let (stem, ext) = match name_str.rsplit_once('.') {
        // 隐藏文件如 `.env` 无 stem，整体当作 stem，不拆扩展名。
        Some((s, e)) if !s.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name_str.to_string(), String::new()),
    };
    let mut n = 1;
    loop {
        let candidate = dir.join(format!("{stem} ({n}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
        n += 1;
    }
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let target = dst.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn explorer_select_argument(path: &Path) -> String {
    let external = crate::security::path_norm::external_string(path);
    format!("/select,\"{external}\"")
}

#[cfg(target_os = "windows")]
pub(super) fn reveal_in_explorer(path: &Path) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;

    let mut cmd = std::process::Command::new("explorer");
    // Explorer 自己解析原始命令行，不遵循普通 argv 约定；路径必须在逗号后单独加引号。
    // 同时剥离 canonicalize 产生的 `\\?\`，否则 Explorer 会静默打开默认系统目录。
    cmd.raw_arg(explorer_select_argument(path));
    crate::process::no_window::apply_std(&mut cmd);
    cmd.spawn()?;
    Ok(())
}

/// 把待复制路径交给 PowerShell 脚本的环境变量名。
#[cfg(target_os = "windows")]
const CLIPBOARD_PATH_ENV: &str = "STABLEDGE_CLIPBOARD_FILE";

/// 写文件列表到剪贴板的 PowerShell 命令。
///
/// 路径经环境变量传入：`-Command` 之后的参数会被 PowerShell 拼进脚本正文（`$args`
/// 拿不到），路径成了脚本末尾的非法记号，每次都以解析错误退出。同时剥离 `\\?\`，
/// 否则资源管理器 / 其它应用拿到的是它们不认的 verbatim 路径。
#[cfg(target_os = "windows")]
fn clipboard_command(path: &Path) -> std::process::Command {
    let script = format!(
        r#"
Add-Type -AssemblyName System.Windows.Forms
$items = New-Object System.Collections.Specialized.StringCollection
[void]$items.Add($env:{CLIPBOARD_PATH_ENV})
[System.Windows.Forms.Clipboard]::SetFileDropList($items)
"#
    );
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-STA", "-Command", &script])
        .env(
            CLIPBOARD_PATH_ENV,
            crate::security::path_norm::external_string(path),
        );
    cmd
}

#[cfg(target_os = "windows")]
pub(super) fn copy_path_to_clipboard(path: &Path) -> std::io::Result<()> {
    let mut cmd = clipboard_command(path);
    crate::process::no_window::apply_std(&mut cmd);
    let status = cmd.status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!(
            "powershell SetFileDropList failed: {status}"
        )))
    }
}

/// 读取剪贴板里的文件列表（资源管理器「复制」文件 / 文件夹后的 CF_HDROP）。
/// 剪贴板里没有文件列表时返回空 Vec。剪贴板可能正被别的进程占着，短暂重试几次。
#[cfg(target_os = "windows")]
pub(super) fn read_clipboard_file_paths() -> std::io::Result<Vec<PathBuf>> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows_sys::Win32::System::Ole::CF_HDROP;
    use windows_sys::Win32::UI::Shell::DragQueryFileW;

    // SAFETY: 标准的 OpenClipboard / GetClipboardData / CloseClipboard 配对；HDROP 句柄归
    // 剪贴板所有，只在打开期间读取，不释放、不跨越 CloseClipboard 使用。
    unsafe {
        if IsClipboardFormatAvailable(u32::from(CF_HDROP)) == 0 {
            return Ok(Vec::new());
        }
        let mut opened = false;
        for _ in 0..5 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if !opened {
            return Err(std::io::Error::last_os_error());
        }
        let handle = GetClipboardData(u32::from(CF_HDROP));
        let mut paths = Vec::new();
        if !handle.is_null() {
            let count = DragQueryFileW(handle, u32::MAX, std::ptr::null_mut(), 0);
            for index in 0..count {
                let len = DragQueryFileW(handle, index, std::ptr::null_mut(), 0);
                if len == 0 {
                    continue;
                }
                let mut buffer = vec![0u16; len as usize + 1];
                let written =
                    DragQueryFileW(handle, index, buffer.as_mut_ptr(), buffer.len() as u32);
                buffer.truncate(written as usize);
                paths.push(PathBuf::from(std::ffi::OsString::from_wide(&buffer)));
            }
        }
        CloseClipboard();
        Ok(paths)
    }
}

/// macOS：读 NSPasteboard 里的 file URL（访达「拷贝」的文件，清单 §79）。
#[cfg(target_os = "macos")]
pub(super) fn read_clipboard_file_paths() -> std::io::Result<Vec<PathBuf>> {
    super::fs_clipboard_macos::read_file_paths()
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) fn read_clipboard_file_paths() -> std::io::Result<Vec<PathBuf>> {
    Ok(Vec::new())
}

#[cfg(target_os = "macos")]
pub(super) fn reveal_in_explorer(path: &Path) -> std::io::Result<()> {
    std::process::Command::new("open")
        .args(["-R", &path.to_string_lossy()])
        .spawn()?;
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) fn reveal_in_explorer(path: &Path) -> std::io::Result<()> {
    // 其它平台回退：打开所在目录。
    let dir = path.parent().unwrap_or(path);
    crate::security::open_path(dir)
}

/// 用系统默认浏览器打开本地文件。`.html` 的关联程序可能是编辑器，所以按
/// `https` 协议的处理程序找浏览器；找不到时退回 `.html` 的关联程序。
#[cfg(target_os = "windows")]
pub(super) fn open_in_default_browser(path: &Path) -> std::io::Result<()> {
    let external = crate::security::path_norm::external_string(path);
    let Some(browser) = default_browser_executable() else {
        return crate::security::open_path(Path::new(&external));
    };
    let url = url::Url::from_file_path(&external)
        .map(|u| u.to_string())
        .unwrap_or(external);
    std::process::Command::new(browser).arg(url).spawn()?;
    Ok(())
}

#[cfg(target_os = "windows")]
pub(super) fn default_browser_executable() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::UI::Shell::{
        AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE,
    };

    let wide = |s: &str| {
        s.encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    let protocol = wide("https");
    let verb = wide("open");
    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    // SAFETY: 输入均为以 0 结尾的 UTF-16；输出缓冲与 `len` 一致，由 API 写入并回填实际长度。
    let hr = unsafe {
        AssocQueryStringW(
            ASSOCF_IS_PROTOCOL,
            ASSOCSTR_EXECUTABLE,
            protocol.as_ptr(),
            verb.as_ptr(),
            buf.as_mut_ptr(),
            &mut len,
        )
    };
    if hr != 0 || len <= 1 {
        return None;
    }
    let exe = PathBuf::from(std::ffi::OsString::from_wide(&buf[..(len as usize - 1)]));
    exe.is_file().then_some(exe)
}

/// macOS：与 Windows 同理，`.html` 的关联程序可能是编辑器。按 `https` 的处理程序找到默认
/// 浏览器 `.app`，执行 `open -a <App> <path>`；找不到时退回 `open <path>`（`.html` 的关联程序）。
#[cfg(target_os = "macos")]
pub(super) fn open_in_default_browser(path: &Path) -> std::io::Result<()> {
    use super::system_app::{default_browser_app, open_in_browser_args};
    let browser = default_browser_app();
    std::process::Command::new("open")
        .args(open_in_browser_args(browser.as_deref(), path))
        .spawn()?;
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) fn open_in_default_browser(path: &Path) -> std::io::Result<()> {
    crate::security::open_path(path)
}

/// macOS：写 NSPasteboard file URL（清单 §78）。
#[cfg(target_os = "macos")]
pub(super) fn copy_path_to_clipboard(path: &Path) -> std::io::Result<()> {
    super::fs_clipboard_macos::write_file_urls(&[path])
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) fn copy_path_to_clipboard(_path: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "system file clipboard is currently only implemented on Windows",
    ))
}

#[cfg(test)]
mod tests {
    use super::read_dir_sorted;
    use std::fs;
    use tempfile::tempdir;

    #[cfg(target_os = "windows")]
    #[test]
    fn explorer_select_uses_external_quoted_path() {
        assert_eq!(
            super::explorer_select_argument(std::path::Path::new(
                r"\\?\D:\workspace with space\report.docx"
            )),
            r#"/select,"D:\workspace with space\report.docx""#
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn clipboard_command_passes_external_path_via_env_not_args() {
        let cmd = super::clipboard_command(std::path::Path::new(r"\\?\D:\out dir\a.png"));
        let args: Vec<_> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(args.last().is_some_and(|s| s.contains("SetFileDropList")));
        assert!(args.iter().all(|a| !a.contains("a.png")));
        let env = cmd
            .get_envs()
            .find(|(k, _)| *k == super::CLIPBOARD_PATH_ENV)
            .and_then(|(_, v)| v)
            .map(|v| v.to_string_lossy().into_owned());
        assert_eq!(env.as_deref(), Some(r"D:\out dir\a.png"));
    }

    /// 成功列举：目录优先、名称不区分大小写升序。
    #[test]
    fn lists_entries_dirs_first_then_name() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("Zfolder")).unwrap();
        fs::create_dir(root.join("afolder")).unwrap();
        fs::write(root.join("b.txt"), b"x").unwrap();
        fs::write(root.join("A.txt"), b"x").unwrap();

        let entries = read_dir_sorted(&root.to_string_lossy()).unwrap();
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        // 目录优先（afolder/Zfolder 大小写无关升序），再文件（A.txt/b.txt）。
        assert_eq!(names, vec!["afolder", "Zfolder", "A.txt", "b.txt"]);
        assert!(entries[0].is_dir && entries[1].is_dir);
        assert!(!entries[2].is_dir && !entries[3].is_dir);
    }

    /// 空目录返回空列表，而非报错。
    #[test]
    fn empty_dir_returns_empty() {
        let dir = tempdir().unwrap();
        let entries = read_dir_sorted(&dir.path().to_string_lossy()).unwrap();
        assert!(entries.is_empty());
    }

    /// 不存在的路径返回 Err（命令层映射为 FS_OP_FAILED）。
    #[test]
    fn nonexistent_path_errors() {
        let dir = tempdir().unwrap();
        let missing = dir.path().join("does_not_exist");
        let result = read_dir_sorted(&missing.to_string_lossy());
        assert!(result.is_err());
    }

    /// 系统级屏蔽：内部目录、`.git`、`~$*` 永不返回，但其它隐藏文件正常展示。
    #[test]
    fn hides_system_entries_but_keeps_other_dotfiles() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join(crate::product::WORKSPACE_MARKER_FILE), b"x").unwrap();
        fs::create_dir(root.join(crate::product::PROJECT_DATA_DIR)).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::write(root.join("~$draft.docx"), b"x").unwrap();
        fs::write(root.join(".env"), b"x").unwrap();
        fs::write(root.join(".gitignore"), b"x").unwrap();
        fs::write(root.join("readme.md"), b"x").unwrap();

        let names: Vec<String> = read_dir_sorted(&root.to_string_lossy())
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert!(!names.contains(&crate::product::WORKSPACE_MARKER_FILE.to_string()));
        assert!(!names.contains(&crate::product::PROJECT_DATA_DIR.to_string()));
        assert!(!names.contains(&".git".to_string()));
        assert!(!names.contains(&"~$draft.docx".to_string()));
        assert!(names.contains(&".env".to_string()), "其它隐藏文件应展示");
        assert!(
            names.contains(&".gitignore".to_string()),
            ".gitignore 不是 .git 目录"
        );
        assert!(names.contains(&"readme.md".to_string()));
    }

    /// 返回的 path 为绝对路径，供前端继续展开 / 打开。
    #[test]
    fn entry_path_is_absolute_child_path() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("note.md"), b"x").unwrap();
        let entries = read_dir_sorted(&dir.path().to_string_lossy()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(
            entries[0].path,
            dir.path().join("note.md").to_string_lossy()
        );
    }

    /// 新建文件成功；对已存在文件再次创建应失败（不覆盖）。
    #[test]
    fn create_file_new_then_conflict() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("a.txt");
        super::create_file(&p.to_string_lossy()).unwrap();
        assert!(p.exists());
        assert!(super::create_file(&p.to_string_lossy()).is_err());
    }

    /// 删除目录应递归移除。
    #[test]
    fn delete_dir_recursive() {
        let dir = tempdir().unwrap();
        let sub = dir.path().join("sub");
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("f.txt"), b"x").unwrap();
        super::delete_path(&sub.to_string_lossy()).unwrap();
        assert!(!sub.exists());
    }

    /// 复制到同目录应自动去重为 `name (1).ext`，不覆盖原文件。
    #[test]
    fn copy_into_dedups_name_on_conflict() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("note.md");
        fs::write(&src, b"hello").unwrap();

        let final_path =
            super::copy_into(&src.to_string_lossy(), &dir.path().to_string_lossy()).unwrap();
        assert_eq!(final_path, dir.path().join("note (1).md"));
        assert!(final_path.exists());
        // 原文件保持不变。
        assert_eq!(fs::read_to_string(&src).unwrap(), "hello");
    }

    /// 复制目录应递归拷贝其内容到目标目录。
    #[test]
    fn copy_into_recursive_dir() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("proj");
        fs::create_dir(&src).unwrap();
        fs::write(src.join("inner.txt"), b"x").unwrap();
        let dest_dir = dir.path().join("dest");
        fs::create_dir(&dest_dir).unwrap();

        let final_path =
            super::copy_into(&src.to_string_lossy(), &dest_dir.to_string_lossy()).unwrap();
        assert_eq!(final_path, dest_dir.join("proj"));
        assert!(final_path.join("inner.txt").exists());
    }
}
