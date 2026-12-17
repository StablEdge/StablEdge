//! 调沙箱启动器的 `probe` 子命令，决定这台机器上沙箱能不能用。
//!
//! 输出契约见 `src-tauri/sandbox-launcher/src/probe.rs`：stdout 每行一项 `键=值`，不认识的
//! 键要忽略；「退出码 0」和「`usable=yes`」同时满足才算可用。报告是启动器在运行任何目标
//! 程序之前自己写的，可以用来决定功能开关；结论只有「用沙箱」和「不可用」两种。
//!
//! 报告里的 `proto` 是启动器命令行契约的代数。它低于 [`REQUIRED_LAUNCHER_PROTO`] 时判不可用：那样的
//! 启动器自检照样能过，但不认宿主每次调用都带的参数，每次调用都会失败（包里的启动器比宿主旧时
//! 实际发生过）。各代加了什么见 `NOTES.md` 的「启动器契约代数」表。
//!
//! 可用的结论记在进程里，之后不再探测；不可用的结论不记，下次调用重新探测（用户按提示
//! 修好系统设置后不用重启应用）。运行中看到沙箱没建起来时由调用方 [`ProbeGate::invalidate`]，
//! 下次调用重新探测。
//!
//! 不可用的「原因」另记一笔（只记能对外说的那几个码），给本地 Skill 脚本的错误返回用，见
//! `linux_unavailable_reason.rs`。它不参与「能不能用」的判断。

use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::linux_status::REASON_LAUNCHER_MISSING;
use super::linux_unavailable_reason::RefusalSlot;
use super::SandboxError;

/// `probe` 的时限。它会真的建一次沙箱做自检，启动器自己不设时限（见其模块注释），由宿主
/// 设。超时算不可用。10 秒是先定的值：自检实际要多久还没在已放行的启动器上量过，量过再调。
pub(super) const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

const SUBCOMMAND_PROBE: &str = "probe";
const PROBE_CWD: &str = "/";
const KEY_USABLE: &str = "usable";
const KEY_REASON: &str = "reason";
const KEY_PROTO: &str = "proto";
/// 报告里没有 `proto` 这一行（加这一行之前的启动器）或值不是纯数字时按这一代算。
const PROTO_UNREPORTED: u32 = 0;
/// 宿主要求启动器至少是这一代：第 2 代起认 `--mask`，而工作区包住应用自己的目录时 `linux_args.rs` 会
/// 带它（第 1 代起认的 `--shm-dir` 每次调用都带）。宿主开始依赖启动器新加的参数或语义时，把这个数提到
/// 对应的代（启动器的 `LAUNCHER_PROTO`、`NOTES.md` 的表、`scripts/linux/package-probes.mjs` 抄的那一份
/// 一起改）。启动器报的数更高时照常用：它不删参数、不改已有参数的意思。
pub(super) const REQUIRED_LAUNCHER_PROTO: u32 = 2;
const USABLE_YES: &str = "yes";
const KEY_VALUE_SEPARATOR: char = '=';
const PROBE_EXIT_USABLE: i32 = 0;

/// 宿主这一侧的失败原因，和启动器报告里的 `SBX_*` 原因码一样：进日志、进状态报告，能对外说的还会记进
/// `linux_unavailable_reason.rs` 的槽。
pub(super) const REASON_SPAWN_FAILED: &str = "PROBE_SPAWN_FAILED";
pub(super) const REASON_WAIT_FAILED: &str = "PROBE_WAIT_FAILED";
pub(super) const REASON_TIMEOUT: &str = "PROBE_TIMEOUT";
pub(super) const REASON_REPORT_MISSING: &str = "PROBE_REPORT_MISSING";
/// 报告说可用，退出码却不是 0（两者必须同时满足）。
pub(super) const REASON_EXIT_MISMATCH: &str = "PROBE_EXIT_MISMATCH";
/// 启动器的契约代数低于宿主的要求：启动器比应用旧，要重装软件包（宿主和启动器在同一个包里）。
pub(super) const REASON_PROTO_TOO_OLD: &str = "PROBE_PROTO_TOO_OLD";
/// 码的写法不合规时记这个值。
pub(super) const CODE_UNRECOGNIZED: &str = "UNRECOGNIZED";
/// 稳定码的长度上限，比现有最长的码宽裕。
const CODE_MAX_LEN: usize = 48;

/// 进日志之前过一遍：只认大写字母、数字、下划线组成、长度不超上限的码。启动器的报错行和
/// 目标程序共用 stderr，目标程序可以伪造，所以不合规的一律记成 [`CODE_UNRECOGNIZED`]。
pub(super) fn log_safe_code(code: &str) -> &str {
    let well_formed = !code.is_empty()
        && code.len() <= CODE_MAX_LEN
        && code
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_');
    if well_formed {
        code
    } else {
        CODE_UNRECOGNIZED
    }
}

/// `probe` 报告里宿主用到的几项。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct ProbeReport<'a> {
    /// 报告里有 `usable` 这一项（不管值是什么），说明启动器确实出了报告。
    pub reported: bool,
    pub usable: bool,
    pub reason: Option<&'a str>,
    /// 启动器的契约代数，没报或看不懂时是 [`PROTO_UNREPORTED`]。
    pub proto: u32,
}

/// 只认纯十进制数字（`str::parse` 还接受前导 `+`）；其余写法和超出范围的都按没报算，结论是不可用。
fn parse_proto(value: Option<&str>) -> u32 {
    value
        .filter(|text| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|text| text.parse().ok())
        .unwrap_or(PROTO_UNREPORTED)
}

/// 解析报告。缺 `usable` 键、值不是 `yes`，都算不可用。
pub(super) fn parse_report(stdout: &str) -> ProbeReport<'_> {
    let value_of = |key: &str| {
        stdout.lines().find_map(|line| {
            line.strip_prefix(key)?
                .strip_prefix(KEY_VALUE_SEPARATOR)
                .map(str::trim_end)
        })
    };
    let usable = value_of(KEY_USABLE);
    ProbeReport {
        reported: usable.is_some(),
        usable: usable == Some(USABLE_YES),
        reason: value_of(KEY_REASON),
        proto: parse_proto(value_of(KEY_PROTO)),
    }
}

/// 探测结论。
pub(super) struct ProbeGate {
    usable: AtomicBool,
    timeout: Duration,
    /// 最近一次判「不可用」的原因；判可用时清掉。
    refusal: RefusalSlot,
}

impl ProbeGate {
    pub(super) const fn new() -> Self {
        Self::with_timeout(PROBE_TIMEOUT)
    }

    pub(super) const fn with_timeout(timeout: Duration) -> Self {
        Self {
            usable: AtomicBool::new(false),
            timeout,
            refusal: RefusalSlot::new(),
        }
    }

    /// 沙箱可用才返回 `Ok`。两个调用同时首次进来会各探测一次，结论相同，不加锁。
    pub(super) async fn ensure_usable(&self, launcher: &Path) -> Result<(), SandboxError> {
        if self.usable.load(Ordering::Acquire) {
            self.refusal.clear();
            return Ok(());
        }
        match run_probe(launcher, self.timeout).await {
            Ok(()) => {
                self.usable.store(true, Ordering::Release);
                self.refusal.clear();
                Ok(())
            }
            Err(reason) => {
                tracing::warn!(
                    reason = log_safe_code(&reason),
                    "Linux 沙箱探测没过，需要沙箱的功能不可用"
                );
                self.refusal.record(&reason);
                Err(SandboxError::Unavailable)
            }
        }
    }

    /// 启动器文件不在（没去探测）：记下原因，返回调用方该报的错误。
    pub(super) fn launcher_missing(&self) -> SandboxError {
        self.refusal.record(REASON_LAUNCHER_MISSING);
        SandboxError::Unavailable
    }

    pub(super) fn refusal(&self) -> &RefusalSlot {
        &self.refusal
    }

    /// 忘掉「可用」的结论，下次调用重新探测。
    pub(super) fn invalidate(&self) {
        self.usable.store(false, Ordering::Release);
    }
}

/// 跑一次 `probe`。失败时返回原因码（启动器报告的，或上面的 `REASON_*`）。原因码没校验过，
/// 进日志或交给界面之前要过 [`log_safe_code`]。
pub(super) async fn run_probe(launcher: &Path, limit: Duration) -> Result<(), String> {
    let mut command = crate::process::no_window::tokio_command(launcher);
    command
        .arg(SUBCOMMAND_PROBE)
        .current_dir(PROBE_CWD)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // 不经专用 spawn 线程：`probe` 进程本身不带父死信号，自检的沙箱认的父是 `probe` 进程。
    let child = command
        .spawn()
        .map_err(|_| REASON_SPAWN_FAILED.to_owned())?;
    // 超时后这个 future 被丢弃，`kill_on_drop` 结束 `probe`，自检的沙箱跟着结束。
    let output = match tokio::time::timeout(limit, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(_)) => return Err(REASON_WAIT_FAILED.to_owned()),
        Err(_) => return Err(REASON_TIMEOUT.to_owned()),
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let report = parse_report(&stdout);
    // 先看代数：启动器太旧时，它报的可用不作数，它报的其他原因修好了也还是用不了，所以这一条排在
    // 报告里的原因前面。没出报告（连 `usable` 都没有）时说不上代数，照旧报「没有报告」。
    if report.reported && report.proto < REQUIRED_LAUNCHER_PROTO {
        return Err(REASON_PROTO_TOO_OLD.to_owned());
    }
    let exited_usable = output.status.code() == Some(PROBE_EXIT_USABLE);
    match (report.usable, exited_usable) {
        (true, true) => Ok(()),
        (true, false) => Err(REASON_EXIT_MISMATCH.to_owned()),
        (false, _) => Err(report.reason.unwrap_or(REASON_REPORT_MISSING).to_owned()),
    }
}

#[cfg(test)]
#[path = "linux_probe_tests.rs"]
mod tests;
