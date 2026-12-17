//! 按当前目录的 git 配置补充推送改写项（报告风险 4）。
//!
//! 通用前缀（`https://` 等）的 `pushInsteadOf` 有三个漏洞，这里按完整 URL 补齐：
//! - remote 显式配了 `pushurl`：git 不对它应用 `pushInsteadOf`，只能用 `insteadOf` 按完整 URL 改写；
//! - 本地有更具体的 `pushInsteadOf`：git 取最长匹配，按 remote 的完整 URL 追加一项就比它长；
//! - remote 用 `insteadOf` 简写（如 `gh:x.git`）：`pushInsteadOf` 先按简写匹配，按简写再追加一项。
//!
//! 指向本机的 URL（本机路径、`file://`）不算对外推送，不补。探测失败（不是仓库、没有 git、超时）
//! 时返回空，通用前缀照常生效。

use super::constants as c;
use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

/// 在 `cwd` 下读 git 配置，返回要追加的（键，值）。`path` 是子进程的 PATH，与命令本身一致。
pub async fn probe(cwd: &Path, path: Option<&OsStr>) -> Vec<(String, String)> {
    let mut cmd = tokio::process::Command::new(c::PROBE_GIT_PROGRAM);
    cmd.args(c::PROBE_GIT_ARGS)
        .current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    if let Some(path) = path {
        cmd.env(crate::runtime_bin::ENV_PATH, path);
    }
    crate::process::no_window::apply_tokio(&mut cmd);
    let timeout = Duration::from_secs(c::PROBE_TIMEOUT_SECS);
    match tokio::time::timeout(timeout, cmd.output()).await {
        Ok(Ok(out)) => {
            let raw = &out.stdout[..out.stdout.len().min(c::PROBE_OUTPUT_MAX_BYTES)];
            entries_from_config(&String::from_utf8_lossy(raw))
        }
        Ok(Err(e)) => {
            tracing::debug!("push_guard probe skipped: {e}");
            Vec::new()
        }
        Err(_) => {
            tracing::warn!("push_guard probe timed out");
            Vec::new()
        }
    }
}

/// 解析 `git config -z --get-regexp` 的输出（条目以 NUL 分隔，条目内键与值以换行分隔）。
pub fn entries_from_config(raw: &str) -> Vec<(String, String)> {
    let mut entries: Vec<(String, String)> = Vec::new();
    for item in raw.split(c::PROBE_ENTRY_SEPARATOR) {
        let Some((key, value)) = item.split_once(c::PROBE_KEY_VALUE_SEPARATOR) else {
            continue;
        };
        let (key, value) = (key.to_ascii_lowercase(), value.trim());
        if value.is_empty() {
            continue;
        }
        let entry = if is_remote_key(&key, c::REMOTE_PUSHURL_SUFFIX) {
            remote_entry(c::INSTEAD_OF_KEY, value)
        } else if is_remote_key(&key, c::REMOTE_URL_SUFFIX) {
            remote_entry(c::PUSH_INSTEAD_OF_KEY, value)
        } else {
            shorthand_entry(&key, value)
        };
        if let Some(entry) = entry.filter(|e| !entries.contains(e)) {
            entries.push(entry);
        }
        if entries.len() >= c::PROBED_ENTRIES_MAX {
            break;
        }
    }
    entries
}

fn is_remote_key(key: &str, suffix: &str) -> bool {
    key.starts_with(c::REMOTE_SECTION_PREFIX) && key.ends_with(suffix)
}

fn remote_entry(rewrite_key: &str, url: &str) -> Option<(String, String)> {
    (!is_local(url)).then(|| (rewrite_key.to_owned(), url.to_owned()))
}

/// `url.<base>.insteadof <简写>`：base 指向对外地址时，按简写追加一项 `pushInsteadOf`。
fn shorthand_entry(key: &str, short: &str) -> Option<(String, String)> {
    let base = key
        .strip_prefix(c::URL_SECTION_PREFIX)?
        .strip_suffix(c::INSTEAD_OF_SUFFIX)?;
    if base.starts_with(c::PUSH_BLOCK_SCHEME) || is_local(base) {
        return None;
    }
    Some((c::PUSH_INSTEAD_OF_KEY.to_owned(), short.to_owned()))
}

/// URL 是否指向本机。带协议的看是不是 `file://`；没有协议时，scp 风格（冒号出现在第一个
/// 路径分隔符之前，且不是 Windows 盘符）算对外，其余按本机路径处理。
pub fn is_local(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with(c::FILE_SCHEME) {
        return true;
    }
    if lower.contains(c::SCHEME_SEPARATOR) {
        return false;
    }
    let Some(colon) = lower.find(c::SCP_HOST_SEPARATOR) else {
        return true;
    };
    let before_separator = lower
        .find(c::PATH_SEPARATORS)
        .is_none_or(|separator| colon < separator);
    let drive = colon == c::DRIVE_COLON_INDEX
        && lower
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphabetic());
    !before_separator || drive
}
