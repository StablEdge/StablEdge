//! 已启用 CLI 的按名调用：在 `<user_root>/runtime/cli-bin` 里为每个可用条目生成 `<name>.cmd`。
//!
//! Agent 子进程的 PATH 含 cli-bin（[`crate::runtime_bin::build_agent_shell_path`]），登记路径所在目录却
//! 不在任何 PATH 上（如 `D:\tools\jq\jq.exe`），所以只有生成 shim，模型才能按 `<cli_index>` 里的名字直接调用。
//!
//! - 只为 [`eligible`] 的条目生成：可用（已启用且已安装）、非 npx、登记了绝对路径、名字安全。
//!   停用、删除、检测失败的条目没有 shim，按名字调用会失败；
//! - 名字只认 `[A-Za-z0-9][A-Za-z0-9._-]*`，不含 `..`、不以 `.` 结尾、不是 Windows 设备名，也不和内置
//!   运行时命令（node / npm / python / git …）同名：同名时不生成，以免盖掉内置命令；
//! - shim 首行是 [`SHIM_MARKER`]。同步时只删除、覆盖带这个标记的 `.cmd`，用户自己放进来的文件不动；
//! - 内容为 UTF-8、CRLF；`%` 写成 `%%`，`setlocal DisableDelayedExpansion` 让 `!` 原样保留，退出码原样透传。
//!   参数经 `%*` 交给目标程序：cmd 会再解释一次参数里未加引号的 `& | < > ^`，见 docs 里的已知限制。
//! - macOS（mac 分支）：文件名、内容、认领与写入换成 [`super::shim_macos`] 的 POSIX 版本（无扩展名、
//!   `#!/bin/sh` + `exec`、0755），由下面几处 `cfg(target_os = "macos")` 选用；Windows 专用的常量与写入函数在 mac 上不用。
#![cfg_attr(target_os = "macos", allow(dead_code))]

use super::filter::is_available;
use super::store;
use super::types::CliToolEntry;
use super::validate;
use crate::runtime_bin::cli_bin_dir;
use crate::runtime_path::{is_within, BUNDLED_RUNTIME_COMMANDS};
use std::collections::BTreeMap;
use std::path::Path;

/// shim 首行标记：带这个标记的文件才由我们管理（覆盖、删除）。
#[cfg(not(target_os = "macos"))]
pub const SHIM_MARKER: &str = "@rem stabledge-cli-shim";
#[cfg(target_os = "macos")]
#[cfg_attr(not(test), allow(unused_imports))] // mac 上只有测试经 shim:: 取用
pub use super::shim_macos::SHIM_MARKER;
/// shim 的扩展名（cmd 与 PowerShell 都按 PATHEXT 认 `.cmd`）。
pub const SHIM_EXTENSION: &str = "cmd";
const SHIM_SETLOCAL: &str = "@setlocal DisableDelayedExpansion";
const SHIM_EXIT: &str = "@exit /b %ERRORLEVEL%";
const LINE_END: &str = "\r\n";
const PERCENT: &str = "%";
const PERCENT_ESCAPED: &str = "%%";
/// 目标路径里出现就不生成：引号会提前结束 `@"<路径>"`，控制字符会拆行。
#[cfg(not(target_os = "macos"))]
const UNSAFE_TARGET_CHARS: &[char] = &['"', '\r', '\n', '\0'];
#[cfg(target_os = "macos")]
use super::shim_macos::UNSAFE_TARGET_CHARS;
/// Windows 保留设备名（不分大小写，带任何扩展名都算）。
const DEVICE_NAMES: &[&str] = &["con", "prn", "aux", "nul", "conin$", "conout$"];
/// 带一位数字后缀的设备名前缀：COM0-9、LPT0-9。
const NUMBERED_DEVICE_PREFIXES: &[&str] = &["com", "lpt"];
const PATH_TRAVERSAL: &str = "..";
const EXTENSION_DOT: char = '.';

fn is_device_name(name: &str) -> bool {
    let stem = name
        .split(EXTENSION_DOT)
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let numbered = NUMBERED_DEVICE_PREFIXES.iter().any(|prefix| {
        stem.strip_prefix(prefix)
            .is_some_and(|rest| rest.len() == 1 && rest.chars().all(|c| c.is_ascii_digit()))
    });
    DEVICE_NAMES.contains(&stem.as_str()) || numbered
}

/// 名字能否直接当 shim 文件名：只含安全字符、不能穿越目录、不是设备名、不和内置运行时命令同名。
pub fn is_safe_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    validate::name(name).is_ok()
        && !name.contains(PATH_TRAVERSAL)
        && !name.ends_with(EXTENSION_DOT)
        && !is_device_name(name)
        && !BUNDLED_RUNTIME_COMMANDS.contains(&lower.as_str())
}

/// 这条登记的 shim 目标（登记的绝对路径）；不该有 shim 时为 None。
fn target_of(entry: &CliToolEntry) -> Option<&Path> {
    if !is_available(entry) || entry.npx_spec.is_some() || !is_safe_name(&entry.name) {
        return None;
    }
    let path = entry.path.as_deref()?;
    let safe = !path.contains(UNSAFE_TARGET_CHARS);
    (safe && Path::new(path).is_absolute()).then_some(Path::new(path))
}

/// 这条登记会不会有 shim（`<cli_index>` 的 invocation 据此给名字还是文件名）。
pub fn eligible(entry: &CliToolEntry) -> bool {
    target_of(entry).is_some()
}

/// shim 文件内容：标记行、关延迟展开、调用目标、透传退出码。
#[cfg(not(target_os = "macos"))]
pub fn content(target: &Path) -> String {
    let quoted = target
        .display()
        .to_string()
        .replace(PERCENT, PERCENT_ESCAPED);
    let lines = [
        SHIM_MARKER.to_owned(),
        SHIM_SETLOCAL.to_owned(),
        format!("@\"{quoted}\" %*"),
        SHIM_EXIT.to_owned(),
    ];
    lines
        .iter()
        .map(|line| format!("{line}{LINE_END}"))
        .collect()
}
#[cfg(target_os = "macos")]
pub use super::shim_macos::content;

/// shim 文件名：`<name>.cmd`。
#[cfg(not(target_os = "macos"))]
fn shim_file_name(name: &str) -> String {
    format!("{name}.{SHIM_EXTENSION}")
}
#[cfg(target_os = "macos")]
use super::shim_macos::shim_file_name;

/// 应有的 shim：小写文件名 → (文件名, 内容)。Windows 文件名不分大小写，同名只取登记表里的第一条。
pub fn plan(entries: &[CliToolEntry], cli_bin: &Path) -> BTreeMap<String, (String, String)> {
    let mut wanted = BTreeMap::new();
    for entry in entries {
        if entry.npx_spec.is_none() && is_available(entry) && !is_safe_name(&entry.name) {
            tracing::debug!(name = %entry.name, "no CLI shim: unsafe or bundled command name");
        }
        let Some(target) = target_of(entry) else {
            continue;
        };
        if is_within(target, cli_bin) {
            tracing::warn!(name = %entry.name, "no CLI shim: registered path is inside cli-bin");
            continue;
        }
        let file_name = shim_file_name(&entry.name);
        let key = file_name.to_ascii_lowercase();
        if wanted.contains_key(&key) {
            tracing::warn!(name = %entry.name, "no CLI shim: name differs only in case");
            continue;
        }
        wanted.insert(key, (file_name, content(target)));
    }
    wanted
}

/// 文件是不是我们生成的 shim（首行是标记）。
#[cfg(not(target_os = "macos"))]
fn is_ours(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| text.lines().next().map(|line| line.trim() == SHIM_MARKER))
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
use super::shim_macos::is_ours;

/// 参与清理判断的文件：扩展名是 `.cmd`。
#[cfg(not(target_os = "macos"))]
fn is_shim_file(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(SHIM_EXTENSION))
}
#[cfg(target_os = "macos")]
use super::shim_macos::is_shim_file;

fn write_atomic(path: &Path, content: &str) -> std::io::Result<()> {
    let tmp = path.with_extension(format!("{SHIM_EXTENSION}.tmp"));
    std::fs::write(&tmp, content)?;
    std::fs::rename(&tmp, path)
}

/// 写入缺失或内容变了的 shim；同名的用户文件不动。
#[cfg(not(target_os = "macos"))]
fn refresh(path: &Path, file_name: &str, body: &str) -> std::io::Result<()> {
    match std::fs::read_to_string(path) {
        Ok(current) if current == *body => Ok(()),
        Ok(_) if !is_ours(path) => {
            tracing::warn!(file = %file_name, "no CLI shim: a user file with this name exists");
            Ok(())
        }
        _ => write_atomic(path, body),
    }
}
#[cfg(target_os = "macos")]
use super::shim_macos::refresh;

/// 让 `cli_bin` 与登记表一致：删掉不再需要的我方 shim，写入缺失或内容变了的 shim。
pub fn sync_dir(cli_bin: &Path, entries: &[CliToolEntry]) -> std::io::Result<()> {
    let wanted = plan(entries, cli_bin);
    if wanted.is_empty() && !cli_bin.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(cli_bin)?;
    for item in std::fs::read_dir(cli_bin)? {
        let path = item?.path();
        let is_cmd = is_shim_file(&path);
        let file = path
            .file_name()
            .map(|f| f.to_string_lossy().to_ascii_lowercase());
        let stale = file.is_some_and(|file| !wanted.contains_key(&file));
        if is_cmd && stale && is_ours(&path) {
            std::fs::remove_file(&path)?;
        }
    }
    for (file_name, body) in wanted.values() {
        refresh(&cli_bin.join(file_name), file_name, body)?;
    }
    Ok(())
}

/// 按登记表同步 `<user_root>/runtime/cli-bin`；失败只记日志，不影响登记表本身的读写。
pub fn sync(user_root: &Path, entries: &[CliToolEntry]) {
    if let Err(error) = sync_dir(&cli_bin_dir(user_root), entries) {
        tracing::warn!(%error, "sync CLI shims failed");
    }
}

/// 读登记表后同步；生成 `<cli_index>` 时调用，应用升级、外部改动登记表后 shim 也会跟上。
pub fn sync_registered(user_root: &Path) {
    match store::load(user_root) {
        Ok(entries) => sync(user_root, &entries),
        Err(error) => tracing::warn!(error = %error.message, "load CLI registry for shims failed"),
    }
}

/// shim 文件的完整路径；只有测试用，非测试构建里会是未用项。
#[cfg(test)]
pub fn shim_path(user_root: &Path, name: &str) -> std::path::PathBuf {
    cli_bin_dir(user_root).join(shim_file_name(name))
}
