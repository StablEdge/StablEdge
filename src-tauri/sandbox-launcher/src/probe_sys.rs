//! `probe` 的事实收集：所有碰系统的动作都在这里，判断和输出在 probe.rs。
//!
//! 只读 /proc 和文件属性，外加两次执行：`bwrap --version`（只在 bwrap 通过可信检查后，实现在
//! bwrap_features.rs），以及自检时执行启动器自身的 `run`。两次都用空环境、固定的绝对路径。
//! 不调 `sysctl` 之类的外部命令：Debian 普通用户的 PATH 里没有 sysctl，而且查 PATH
//! 等于让调用方决定执行什么程序。

use std::ffi::OsString;
use std::fs;
use std::io;
use std::os::unix::process::ExitStatusExt;
use std::path::Path;
use std::process::{Command, ExitStatus, Stdio};

use crate::bwrap_features::{features_for, query_bwrap_version};
use crate::error::SbxError;
use crate::outer::{self, BwrapLookup};
use crate::probe::{should_selftest, BwrapState, Facts, SelfTest};
use crate::VERSION_LINE;

const SYSCTL_APPARMOR_RESTRICT_USERNS: &str =
    "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
const SYSCTL_MAX_USER_NAMESPACES: &str = "/proc/sys/user/max_user_namespaces";
/// Debian 系内核的补丁加的开关，上游内核和 Fedora 没有。
const SYSCTL_UNPRIVILEGED_USERNS_CLONE: &str = "/proc/sys/kernel/unprivileged_userns_clone";

/// 本进程的 AppArmor 标签。用 `attr/apparmor/current` 而不是 `attr/current`：
/// 后者属于「第一个登记的安全模块」，在 Fedora 上读到的是 SELinux 的上下文，
/// 会被误当成 AppArmor 标签。内核没编 AppArmor 时这个文件不存在，编了没启用时
/// 读它报错，两种情况都算读不到。
const APPARMOR_LABEL_FILE: &str = "/proc/self/attr/apparmor/current";

/// landlock_create_ruleset 的标志：不建规则集，只查询内核支持到第几代（linux/landlock.h）。
const LANDLOCK_CREATE_RULESET_VERSION: libc::c_long = 1;

const LABEL_MAX_CHARS: usize = 256;
const DETAIL_MAX_CHARS: usize = 300;

/// 自检时绑进沙箱的系统目录（存在才绑）。静态链接的发行版启动器只需要它自己；
/// 开发时 cargo 编出的动态版还要动态链接器和 libc，所以和真实调用一样把系统目录带上。
const SELFTEST_SYSTEM_DIRS: [&str; 3] = ["/usr", "/lib", "/lib64"];

fn clip(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

/// 只记第一条说明：事实按 probe::decide 的判断顺序收集，第一条就是结论对应的那条。
fn note(detail: &mut String, text: &str) {
    if detail.is_empty() {
        *detail = clip(text, DETAIL_MAX_CHARS);
    }
}

/// 内核支持的 Landlock 代数。内核没编（ENOSYS）或启动时没启用（EOPNOTSUPP）时
/// 返回错误。
fn query_landlock_abi() -> io::Result<u32> {
    // SAFETY: 带版本查询标志时内核不读用户态内存，属性指针给空、长度给 0 正是它要求的传法。
    let abi = unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            std::ptr::null::<libc::c_void>(),
            0_usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    };
    if abi < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(u32::try_from(abi).unwrap_or(u32::MAX))
}

/// sysctl 文件的内容是一个十进制数加换行。
fn parse_number(text: &str) -> Option<u64> {
    text.trim().parse().ok()
}

/// 读一个数值型 sysctl。文件不存在、读不了、内容不是数字都算「没有」。
fn read_number(path: &str) -> Option<u64> {
    parse_number(&fs::read_to_string(path).ok()?)
}

/// 标签文件的内容以换行或 NUL 结尾，例如 `unconfined`、`stabledge-sandbox (unconfined)`。
fn clean_label(raw: &[u8]) -> Option<String> {
    let end = raw
        .iter()
        .position(|byte| *byte == 0 || *byte == b'\n')
        .unwrap_or(raw.len());
    let label = String::from_utf8_lossy(&raw[..end]);
    let label = label.trim();
    (!label.is_empty()).then(|| clip(label, LABEL_MAX_CHARS))
}

/// 自检的命令行（从 `run` 开始，不含启动器自身路径）：在断网、只看得见系统目录和
/// 启动器自己的沙箱里执行「启动器自身 --version」。`exists` 判断系统目录在不在。
fn selftest_args(self_path: &Path, exists: impl Fn(&str) -> bool) -> Vec<OsString> {
    let mut args = vec![OsString::from("run")];
    for dir in SELFTEST_SYSTEM_DIRS {
        if exists(dir) {
            args.push(OsString::from("--rx"));
            args.push(OsString::from(dir));
        }
    }
    args.push(OsString::from("--rx"));
    args.push(self_path.as_os_str().to_os_string());
    for item in ["--net", "deny", "--cwd", "/", "--"] {
        args.push(OsString::from(item));
    }
    args.push(self_path.as_os_str().to_os_string());
    args.push(OsString::from("--version"));
    args
}

fn describe_status(status: ExitStatus) -> String {
    match (status.code(), status.signal()) {
        (Some(code), _) => format!("退出码 {code}"),
        (None, Some(signal)) => format!("被信号 {signal} 结束"),
        (None, None) => "退出状态未知".to_string(),
    }
}

/// 判断自检结果：正常退出且输出正好是版本行才算通过。失败时把 stderr 的第一行
/// （通常是 `bwrap: …` 或 `stabledge-sandbox: SBX_…`）带进说明。
fn judge_selftest(ok: bool, status: &str, stdout: &[u8], stderr: &[u8]) -> (SelfTest, String) {
    if ok && String::from_utf8_lossy(stdout).trim_end() == VERSION_LINE {
        return (SelfTest::Ok, String::new());
    }
    let stderr = String::from_utf8_lossy(stderr);
    let first_line = stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let detail = if ok {
        format!("自检输出和预期不符（{status}）")
    } else if first_line.is_empty() {
        format!("自检失败（{status}），stderr 没有输出")
    } else {
        format!("自检失败（{status}）：{first_line}")
    };
    (SelfTest::Failed, clip(&detail, DETAIL_MAX_CHARS))
}

fn run_selftest(self_path: &Path) -> (SelfTest, String) {
    let output = Command::new(self_path)
        .args(selftest_args(self_path, |dir| Path::new(dir).exists()))
        .env_clear()
        .stdin(Stdio::null())
        .output();
    match output {
        Ok(output) => {
            let status = describe_status(output.status);
            judge_selftest(
                output.status.success(),
                &status,
                &output.stdout,
                &output.stderr,
            )
        }
        Err(err) => {
            let detail = format!("无法启动自检：{err}");
            (SelfTest::Failed, clip(&detail, DETAIL_MAX_CHARS))
        }
    }
}

/// 收集全部事实。只有需要自检却取不到自身路径时才返回错误，其余情况都如实记进
/// `Facts`，由 probe::decide 下结论。
pub fn gather() -> Result<Facts, SbxError> {
    let mut detail = String::new();

    let landlock_abi = match query_landlock_abi() {
        Ok(abi) => abi,
        Err(err) => {
            note(&mut detail, &format!("查询 Landlock 失败：{err}"));
            0
        }
    };

    let (bwrap_state, bwrap_path, bwrap_mode) = match outer::lookup_bwrap() {
        BwrapLookup::Trusted { path, mode } => (BwrapState::Ok, Some(path), mode),
        BwrapLookup::Untrusted { path, error } => {
            note(&mut detail, error.message());
            (BwrapState::Untrusted, Some(path), 0)
        }
        BwrapLookup::Missing(error) => {
            note(&mut detail, error.message());
            (BwrapState::Missing, None, 0)
        }
    };
    // 不可信的 bwrap 不执行，版本号留空。
    let bwrap_version = match (bwrap_state, bwrap_path) {
        (BwrapState::Ok, Some(path)) => query_bwrap_version(path),
        _ => None,
    };
    let bwrap_setuid = outer::is_setuid(bwrap_mode);
    // 和 `run` 用同一个函数算，报告里说的就是 `run` 实际会做的。
    let bwrap_features = bwrap_version
        .as_deref()
        .and_then(|version| features_for(version, bwrap_setuid));

    let mut facts = Facts {
        landlock_abi,
        bwrap_state,
        bwrap_path: bwrap_path.map(str::to_string),
        bwrap_version,
        bwrap_setuid,
        bwrap_features,
        apparmor_restrict_userns: read_number(SYSCTL_APPARMOR_RESTRICT_USERNS),
        apparmor_label: fs::read(APPARMOR_LABEL_FILE)
            .ok()
            .and_then(|raw| clean_label(&raw)),
        max_user_namespaces: read_number(SYSCTL_MAX_USER_NAMESPACES),
        unprivileged_userns_clone: read_number(SYSCTL_UNPRIVILEGED_USERNS_CLONE),
        selftest: SelfTest::Skipped,
        detail,
    };

    if should_selftest(&facts) {
        let self_path = outer::self_path()?;
        let (result, why) = run_selftest(&self_path);
        facts.selftest = result;
        note(&mut facts.detail, &why);
    }
    Ok(facts)
}

#[cfg(test)]
#[path = "probe_sys_tests.rs"]
mod tests;
