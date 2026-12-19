//! 已启用 CLI 的按名调用：在 `<user_root>/runtime/cli-bin` 里为每个可用条目生成一个 shim 文件。
//!
//! Agent 子进程的 PATH 含 cli-bin（[`crate::runtime_bin::build_agent_shell_path`]），登记路径所在目录却
//! 不在任何 PATH 上（如 `D:\tools\jq\jq.exe`），所以只有生成 shim，模型才能按 `<cli_index>` 里的名字直接调用。
//!
//! shim 长什么样是数据（[`ShimFormat`]，两种格式和各自的转义规则见 [`super::shim_format`]）：Windows 是
//! `<name>.cmd`，其他系统是没有扩展名的 `/bin/sh` 脚本，这台机器用哪一种见 [`HOST_SHIM`]。这里的生成和清理
//! 逻辑不分系统，只读格式里的数据。
//!
//! - 只为 [`eligible`] 的条目生成：可用（已启用且已安装）、非 npx、登记了绝对路径、名字安全。
//!   停用、删除、检测失败的条目没有 shim，按名字调用会失败；
//! - 名字只认 `[A-Za-z0-9][A-Za-z0-9._-]*`，不含 `..`、不以 `.` 结尾、不是 Windows 设备名，也不和内置
//!   运行时命令（node / npm / python / git …）同名：同名时不生成，以免盖掉内置命令；
//! - shim 开头是格式的固定几行（标记行在其中）。同步时只删除、覆盖开头对得上的文件，用户自己放进来的
//!   文件不动（读不出来的同名文件也算用户的，不覆盖）。

use super::filter::is_available;
use super::shim_format::{ShimFormat, HOST_SHIM};
use super::store;
use super::types::CliToolEntry;
use super::validate;
use crate::runtime_bin::cli_bin_dir;
use crate::runtime_path::{is_within, BUNDLED_RUNTIME_COMMANDS};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

/// 写 shim 时的临时文件后缀（写完改名成正式文件名）。
const TMP_SUFFIX: &str = ".tmp";
/// 判断文件是不是我们的 shim 时最多读这么多字节：开头几行都很短，不为此读完别人的大文件。
const HEAD_PROBE_BYTES: u64 = 256;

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
fn target_of<'a>(entry: &'a CliToolEntry, format: &ShimFormat) -> Option<&'a Path> {
    if !is_available(entry) || entry.npx_spec.is_some() || !is_safe_name(&entry.name) {
        return None;
    }
    let path = entry.path.as_deref()?;
    let safe = !path.contains(format.unsafe_target_chars);
    (safe && Path::new(path).is_absolute()).then_some(Path::new(path))
}

/// 这条登记会不会有 shim（`<cli_index>` 的 invocation 据此给名字还是文件名）。
pub fn eligible(entry: &CliToolEntry) -> bool {
    target_of(entry, HOST_SHIM).is_some()
}

/// 应有的 shim：文件名的比较键（只差大小写算不算同一个文件，由格式决定）→ (文件名, 内容)。
pub type Wanted = BTreeMap<String, (String, String)>;

/// 按登记表算出应有的 shim。文件名不分大小写的格式里，只差大小写的名字只取登记表里的第一条。
pub fn plan(entries: &[CliToolEntry], cli_bin: &Path, format: &ShimFormat) -> Wanted {
    let mut wanted = BTreeMap::new();
    for entry in entries {
        if entry.npx_spec.is_none() && is_available(entry) && !is_safe_name(&entry.name) {
            tracing::debug!(name = %entry.name, "no CLI shim: unsafe or bundled command name");
        }
        let Some(target) = target_of(entry, format) else {
            continue;
        };
        if is_within(target, cli_bin) {
            tracing::warn!(name = %entry.name, "no CLI shim: registered path is inside cli-bin");
            continue;
        }
        let file_name = format.file_name(&entry.name);
        let key = format.key(&file_name);
        if wanted.contains_key(&key) {
            tracing::warn!(name = %entry.name, "no CLI shim: name differs only in case");
            continue;
        }
        wanted.insert(key, (file_name, format.content(target)));
    }
    wanted
}

/// 文件是不是我们生成的 shim：开头几行（各行去掉首尾空白后）和格式的固定开头逐行相同。
fn is_ours(path: &Path, format: &ShimFormat) -> bool {
    let mut head = Vec::new();
    let read = std::fs::File::open(path)
        .and_then(|file| file.take(HEAD_PROBE_BYTES).read_to_end(&mut head));
    if read.is_err() {
        return false;
    }
    let text = String::from_utf8_lossy(&head);
    let mut lines = text.lines();
    format
        .head
        .iter()
        .all(|expected| lines.next().is_some_and(|line| line.trim() == *expected))
}

/// 给文件加可执行权限；不靠权限位决定能不能执行的系统上什么都不做。
#[cfg(unix)]
fn mark_executable(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    /// 所有人可读可执行，只有属主可写。
    const SHIM_FILE_MODE: u32 = 0o755;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(SHIM_FILE_MODE))
}

#[cfg(not(unix))]
fn mark_executable(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

/// 先写到同目录的临时文件（文件名加 [`TMP_SUFFIX`]），再改名成正式文件。
fn write_atomic(path: &Path, content: &str, format: &ShimFormat) -> std::io::Result<()> {
    let mut tmp_name = path.file_name().unwrap_or_default().to_os_string();
    tmp_name.push(TMP_SUFFIX);
    let tmp: PathBuf = path.with_file_name(tmp_name);
    std::fs::write(&tmp, content)?;
    if format.executable {
        mark_executable(&tmp)?;
    }
    std::fs::rename(&tmp, path)
}

/// 目录里这个文件是不是「不再需要的我方 shim」。
fn is_stale(path: &Path, wanted: &Wanted, format: &ShimFormat) -> bool {
    let Some(file) = path.file_name().map(|f| f.to_string_lossy().into_owned()) else {
        return false;
    };
    let needed = wanted.contains_key(&format.key(&file));
    format.may_be_shim(path) && !needed && is_ours(path, format)
}

/// 让 `cli_bin` 与登记表一致：删掉不再需要的我方 shim，写入缺失或内容变了的 shim。
pub fn sync_dir(
    cli_bin: &Path,
    entries: &[CliToolEntry],
    format: &ShimFormat,
) -> std::io::Result<()> {
    let wanted = plan(entries, cli_bin, format);
    if wanted.is_empty() && !cli_bin.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(cli_bin)?;
    for item in std::fs::read_dir(cli_bin)? {
        let path = item?.path();
        if is_stale(&path, &wanted, format) {
            std::fs::remove_file(&path)?;
        }
    }
    for (file_name, body) in wanted.values() {
        let path = cli_bin.join(file_name);
        // 同名文件已存在但不是我们的（含读不出来的）：是用户的文件，不覆盖。
        if path.symlink_metadata().is_ok() && !is_ours(&path, format) {
            tracing::warn!(file = %file_name, "no CLI shim: a user file with this name exists");
            continue;
        }
        let unchanged = std::fs::read_to_string(&path).is_ok_and(|current| current == *body);
        if !unchanged {
            write_atomic(&path, body, format)?;
        }
    }
    Ok(())
}

/// 按登记表同步 `<user_root>/runtime/cli-bin`；失败只记日志，不影响登记表本身的读写。
pub fn sync(user_root: &Path, entries: &[CliToolEntry]) {
    if let Err(error) = sync_dir(&cli_bin_dir(user_root), entries, HOST_SHIM) {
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

/// 某种格式下 shim 文件的完整路径；只有测试用，非测试构建里会是未用项。
#[cfg(test)]
pub fn shim_path(user_root: &Path, name: &str, format: &ShimFormat) -> PathBuf {
    cli_bin_dir(user_root).join(format.file_name(name))
}
