//! bubblewrap 的版本，以及要看版本和安装方式才能用的选项。
//!
//! 基线是 bubblewrap 0.6.1（Ubuntu 22.04 自带）：bwrap_cmd.rs 里无条件使用的选项在这个
//! 版本里都有。下面这一项是较新版本才有的，按这台机器上 bwrap 的实际版本决定用不用，
//! 不看发行版名字：
//!
//! | 选项 | 起始版本 | setuid 安装的 bwrap | 用来做什么 |
//! |---|---|---|---|
//! | `--disable-userns` | 0.8.0 | 不能用 | 「沙箱里不能再建 user namespace」的第二道（第一道是内层 seccomp） |
//!
//! 依据（11-20 查的，没有逐个版本实跑）：
//!
//! - 起始版本：上游 0.8.0 的发布说明。
//! - `--disable-userns` 不能用于 setuid 安装、且必须同时给 `--unshare-user`：0.9.0 的手册。
//! - 上游从 0.12.0 起不再支持 setuid 安装，所以 setuid 这一列只对更早的版本有意义。
//!   在 setuid 安装的机器上这一项实际会怎样没有验过，这里一律按不能用处理。
//!
//! 取不到版本、或者版本号看不懂时，`run` 直接失败（`SBX_BWRAP_VERSION_UNKNOWN`），不按
//! 「大概是老版本」处理：那等于在说不清的状态下悄悄少一道防护。条件不满足（版本老、
//! setuid 安装）是另一回事：那是看清了之后的结论，沙箱照常建，只是没有这一项。
//!
//! 沙箱里的 `/dev/shm` 不看版本：它由调用方用 `--shm-dir` 给一个磁盘目录，各版本做法
//! 相同（见 shm_dir.rs）。

use std::process::{Command, Stdio};

use crate::error::SbxError;

/// `bwrap --version` 输出的开头，后面跟版本号。
const BWRAP_VERSION_PREFIX: &str = "bubblewrap ";
const VERSION_MAX_CHARS: usize = 32;

/// `--disable-userns` 是 0.8.0 加的。
const DISABLE_USERNS_SINCE: (u32, u32, u32) = (0, 8, 0);

/// 这台机器上的 bwrap 能用哪些较新的选项。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BwrapFeatures {
    /// 加 `--disable-userns`。
    pub disable_userns: bool,
}

impl BwrapFeatures {
    /// 只用基线选项。
    #[cfg(test)]
    pub const BASELINE: Self = Self {
        disable_userns: false,
    };
}

/// 版本号里允许出现的字符（发行版可能带 `-`、`+`、`~` 后缀）。
fn is_version_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '~')
}

/// 从 `bwrap --version` 的输出里取版本号，例如 `bubblewrap 0.9.0` 取 `0.9.0`。
/// 形状不对就当取不到，不把任意输出原样放进报告。
pub fn parse_bwrap_version(stdout: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stdout);
    let version = text.lines().next()?.strip_prefix(BWRAP_VERSION_PREFIX)?;
    let version = version.trim();
    let well_formed = !version.is_empty()
        && version.chars().count() <= VERSION_MAX_CHARS
        && version.chars().all(is_version_char);
    well_formed.then(|| version.to_string())
}

/// 执行 `bwrap --version` 取版本号。调用方要先确认 `path` 通过了可信检查。
pub fn query_bwrap_version(path: &str) -> Option<String> {
    let output = Command::new(path)
        .arg("--version")
        .env_clear()
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    parse_bwrap_version(&output.stdout)
}

/// 一个分量开头的数字，例如 `0-2+b1` 取 0。开头不是数字就是看不懂。
fn leading_number(part: &str) -> Option<u32> {
    let end = part
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(part.len());
    part[..end].parse().ok()
}

/// 把版本号拆成（主、次、修订）。至少要有主、次两段；没有第三段时按 0 算。
fn numeric_version(version: &str) -> Option<(u32, u32, u32)> {
    let mut parts = version.split('.');
    let major = leading_number(parts.next()?)?;
    let minor = leading_number(parts.next()?)?;
    let patch = match parts.next() {
        Some(part) => leading_number(part)?,
        None => 0,
    };
    Some((major, minor, patch))
}

/// 由版本号和安装方式得出能用的选项（纯函数）。版本号看不懂时返回 `None`。
pub fn features_for(version: &str, setuid: bool) -> Option<BwrapFeatures> {
    let version = numeric_version(version)?;
    Some(BwrapFeatures {
        disable_userns: !setuid && version >= DISABLE_USERNS_SINCE,
    })
}

/// `run` 用：查这台机器上的 bwrap 能用哪些选项。`setuid` 是它的安装方式。
pub fn detect(path: &str, setuid: bool) -> Result<BwrapFeatures, SbxError> {
    let version = query_bwrap_version(path).ok_or_else(|| {
        SbxError::BwrapVersionUnknown(format!(
            "取不到 {path} 的版本（执行 {path} --version 失败，或输出不是「bubblewrap 版本号」）"
        ))
    })?;
    features_for(&version, setuid)
        .ok_or_else(|| SbxError::BwrapVersionUnknown(format!("看不懂 {path} 的版本号：{version}")))
}

#[cfg(test)]
#[path = "bwrap_features_tests.rs"]
mod tests;
