//! Linux 上定位后台浏览器用的 Chromium 系浏览器（Google Chrome 优先，其次 Chromium）并校验版本。
//!
//! 能用哪些、按什么顺序、怎么认，都写在配置表 [`CANDIDATES`] 里（见 `chrome_candidates.rs`）。
//! 按表的顺序逐项、每项按命令名、同一个命令名再按 `PATH` 的先后找，找到后跑一次 `--version`，
//! 输出必须以该项的 `version_prefix` 开头才算数：被软链成同名命令的别的浏览器、用户放在 `~/bin`
//! 里的同名脚本都不认，也不挡后面真正能用的。认出是 [`UNSUPPORTED_PACKAGINGS`] 里的打包方式
//! （snap）时同样跳过，但记下来，最后给专门的提示。Linux 的安装目录里没有 Windows 那种按版本号
//! 命名的子目录，所以不复用 [`super::locate`] 的读法。
//!
//! 查找逻辑是纯函数（两张表、`PATH`、可执行判断、读版本都经参数传入），各平台都能单测；
//! 真正读环境、起子进程的 `resolve_exe` 只在 Linux 上编译。
//!
//! 都不能用时不退回别的后端，由 [`exe_from_lookup`]（`chrome_refusal.rs`）给出带稳定 code 的工具错误。

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

#[path = "chrome_candidates.rs"]
mod candidates;
pub use candidates::{Candidate, UnsupportedPackaging, CANDIDATES, UNSUPPORTED_PACKAGINGS};
#[path = "chrome_refusal.rs"]
mod refusal;
pub use refusal::exe_from_lookup;

const VERSION_SEPARATOR: char = '.';

/// 判断某个路径是不是可执行文件。
pub type ExecutableProbe<'a> = &'a dyn Fn(&Path) -> bool;
/// 取 `<exe> --version` 的标准输出；起不来、非零退出、超时为 `None`。
pub type VersionReader<'a> = &'a dyn Fn(&Path) -> Option<String>;

/// 一个可用的浏览器。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChromeInstall {
    /// 候选表里的名字（`Google Chrome`、`Chromium`）。
    pub browser: &'static str,
    /// `PATH` 里命中的那个文件（官方包里是启动脚本，不解析成真正的二进制：
    /// 脚本负责设好浏览器需要的环境变量）。
    pub exe: PathBuf,
    pub major_version: u32,
}

/// 查找结果。几种失败要给用户不同的提示，所以分开；两种「认出来但不能用」都只带第一个。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChromeLookup {
    Found(ChromeInstall),
    /// 候选命令都不在 `PATH` 里，或者在但确认不了是候选表里的浏览器。
    NotInstalled,
    /// 认出来了，但版本低于该项的最低主版本。
    TooOld {
        browser: &'static str,
        exe: PathBuf,
        major_version: u32,
        min_major: u32,
    },
    /// 认出来了，但打包方式不支持。
    UnsupportedPackaging {
        browser: &'static str,
        exe: PathBuf,
        packaging: UnsupportedPackaging,
    },
}

/// 按 `candidates` 的顺序找第一个能用的浏览器。先按候选项、同一项先按命令名、同一个命令名
/// 再按 `PATH` 里的先后。
///
/// 某个命中认不出、太旧或打包方式不支持时继续看下一个（`PATH` 靠后的同名命令、另一个命令名、
/// 下一个候选项，都可能指向不同的安装）；都不能用时报第一个「认出来但不能用」的，一个都没认出来
/// 才是 [`ChromeLookup::NotInstalled`]。
pub fn locate_in(
    candidates: &[Candidate],
    packagings: &[UnsupportedPackaging],
    path_var: Option<&OsStr>,
    is_executable: ExecutableProbe<'_>,
    read_version: VersionReader<'_>,
) -> ChromeLookup {
    let mut rejected = None;
    for candidate in candidates {
        for command in candidate.commands {
            for exe in hits_on_path(path_var, command, is_executable) {
                match judge(candidate, packagings, exe, read_version) {
                    found @ ChromeLookup::Found(_) => return found,
                    ChromeLookup::NotInstalled => {}
                    unusable => {
                        rejected.get_or_insert(unusable);
                    }
                }
            }
        }
    }
    rejected.unwrap_or(ChromeLookup::NotInstalled)
}

/// 看 `PATH` 里的一个命中：能用为 `Found`，认不出为 `NotInstalled`，其余是认出来但不能用。
/// 路径已经说明是不支持的打包方式时不再问版本（snap 冷启动要几秒）。
fn judge(
    candidate: &Candidate,
    packagings: &[UnsupportedPackaging],
    exe: PathBuf,
    read_version: VersionReader<'_>,
) -> ChromeLookup {
    let by_path = packagings
        .iter()
        .find(|p| p.path_prefixes.iter().any(|dir| exe.starts_with(dir)));
    if let Some(packaging) = by_path {
        return unsupported(candidate, exe, *packaging);
    }
    let output = read_version(&exe);
    let Some((major_version, tail)) = output
        .as_deref()
        .and_then(|output| parse_version(candidate.version_prefix, output))
    else {
        tracing::warn!(
            target: "stabledge::agent_browser",
            exe = %exe.display(),
            browser = candidate.name,
            "candidate did not identify itself as the expected browser; skipped"
        );
        return ChromeLookup::NotInstalled;
    };
    let by_marker = packagings.iter().find(|p| {
        tail.split_whitespace().any(|word| {
            p.version_markers
                .iter()
                .any(|m| word.eq_ignore_ascii_case(m))
        })
    });
    if let Some(packaging) = by_marker {
        return unsupported(candidate, exe, *packaging);
    }
    if major_version >= candidate.min_major {
        return ChromeLookup::Found(ChromeInstall {
            browser: candidate.name,
            exe,
            major_version,
        });
    }
    tracing::warn!(
        target: "stabledge::agent_browser",
        exe = %exe.display(),
        browser = candidate.name,
        major = major_version,
        "browser too old for agent browser backend"
    );
    ChromeLookup::TooOld {
        browser: candidate.name,
        exe,
        major_version,
        min_major: candidate.min_major,
    }
}

fn unsupported(
    candidate: &Candidate,
    exe: PathBuf,
    packaging: UnsupportedPackaging,
) -> ChromeLookup {
    tracing::warn!(
        target: "stabledge::agent_browser",
        exe = %exe.display(),
        browser = candidate.name,
        packaging = packaging.name,
        "browser packaging not supported by agent browser backend; skipped"
    );
    ChromeLookup::UnsupportedPackaging {
        browser: candidate.name,
        exe,
        packaging,
    }
}

/// `PATH` 的各目录里叫 `command` 的可执行文件，按 `PATH` 的先后全部列出（`PATH` 里重复写的目录
/// 只算一次）。相对目录一律跳过：不从「当前目录」这类位置起浏览器。
fn hits_on_path(
    path_var: Option<&OsStr>,
    command: &str,
    is_executable: ExecutableProbe<'_>,
) -> Vec<PathBuf> {
    let Some(path_var) = path_var else {
        return Vec::new();
    };
    let mut hits: Vec<PathBuf> = Vec::new();
    for dir in std::env::split_paths(path_var).filter(|dir| dir.is_absolute()) {
        let candidate = dir.join(command);
        if is_executable(&candidate) && !hits.contains(&candidate) {
            hits.push(candidate);
        }
    }
    hits
}

/// 从 `--version` 的输出里取主版本；不以 `prefix` 开头或版本号不成形返回 `None`。
/// 只有测试用（探测本身走 `parse_version`）。
#[cfg(test)]
pub fn parse_major(prefix: &str, output: &str) -> Option<u32> {
    parse_version(prefix, output).map(|(major, _)| major)
}

/// 同 `parse_major`，另带版本号后面剩下的部分（发行版、打包方式等标记）。
fn parse_version<'o>(prefix: &str, output: &'o str) -> Option<(u32, &'o str)> {
    let rest = output.trim_start().strip_prefix(prefix)?;
    // 前缀后面必须隔着空白，`Google ChromeFoo 1.2.3.4` 这类不算。
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let rest = rest.trim_start();
    let (version, tail) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
    let segments: Vec<u32> = version
        .split(VERSION_SEPARATOR)
        .map(|segment| segment.parse::<u32>().ok())
        .collect::<Option<_>>()?;
    // 必须正好是 `a.b.c.d` 四段数字。
    match segments.as_slice() {
        [major, _, _, _] => Some((*major, tail)),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
pub use real::resolve_exe;

#[cfg(target_os = "linux")]
#[path = "chrome_locate_linux.rs"]
mod real;

#[cfg(test)]
#[path = "chrome_locate_fallback_tests.rs"]
mod fallback_tests;
#[cfg(test)]
#[path = "chrome_locate_snap_tests.rs"]
mod snap_tests;
#[cfg(test)]
#[path = "chrome_locate_tests.rs"]
mod tests;
