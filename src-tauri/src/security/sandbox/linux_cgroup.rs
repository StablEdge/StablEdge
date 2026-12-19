//! 整组资源上限：把一次调用（或一个长驻 Worker）的所有进程放进一个临时的 systemd scope，由 cgroup 按
//! 「这些进程加起来」限资源。做法是在启动器前面套一层 `systemd-run --user --scope …`：它向用户自己的
//! systemd 管理器登记完 scope 就 execve 成后面的程序（同一个进程号，三台实测），所以调用方手里的子进程、
//! 退出码、三个标准流、bwrap 的 `--die-with-parent` 那条链都和不套时一样，启动器的命令行一个字不变。
//!
//! # 给不出时照常执行
//!
//! 这是加在沙箱外面的一层资源上限，不是隔离：文件、网络、进程空间的隔离都在启动器里，和有没有这一层
//! 无关。探到本机给不出（原因码见 `REASON_*`）时，调用照常经启动器执行，只带原来的 `--rlimit-*`，
//! 记一行日志，状态报告里写明（`linux_status.rs`）。这不是「不经沙箱执行」。
//!
//! # 不得重跑
//!
//! `systemd-run` 自己失败时退出码是 1、stderr 是一句英文（各版本写法不同），和脚本自己退出 1 分不开。
//! 所以带了 scope 的调用不管怎么失败，结果都照实交回，**绝不去掉 scope 再跑一遍**（脚本可能已经执行过）。
//! 调用方只做一件事：退出码非 0 时调 [`GroupGate::invalidate`]，下一次调用前重新探测
//! （结论怎么记、什么时候重探见 `linux_cgroup_gate.rs`）。
//!
//! # 参数必须原样到达
//!
//! 新版 `systemd-run` 默认会把命令行里的 `$…` 当环境变量展开（systemd 259 实测），脚本的参数会被悄悄
//! 改掉。认 `--expand-environment=no` 的版本每次都带它；探测时让目标把一串带特殊字符的参数吐回来，
//! 逐字节相同才算可用（`linux_cgroup_probe.rs`）。
//!
//! # 各项上限
//!
//! | 量 | scope 属性 | 说明 |
//! |---|---|---|
//! | 内存 | `MemoryMax`、`MemorySwapMax=0`，认的话加 `OOMPolicy=kill` | 两个必须一起给，否则有交换的系统上等于没限。数是每进程上限推出来的（`policy.rs` 的 `group_memory_bytes`） |
//! | CPU | `CPUQuota` | 只在 cpu 控制器交给了用户时给；没交给时 `systemd-run` 照样返回 0、一句不说，所以靠探测 |
//!
//! CPU 百分比的意思和 Windows 后端一致：占**整台机器**的份额（Windows 的 Job 对象按全部处理器算——这一点
//! 凭的是微软文档，没在 Windows 上量过）。`CPUQuota` 的 100% 是一个核，所以给的是「百分比 × 核数」，百分比
//! 超过 100 的按 100 算。核数取宿主进程可用的核数：宿主自己被限了核时这个数会变小，不另处理。
//!
//! # 每次调用自己的 slice
//!
//! scope 每次都有自己的名字，并放进一层只给它用的 slice（`linux_cgroup_slice.rs`）：整组内存超没超限读的是
//! slice 的计数文件（`linux_cgroup_oom.rs`），调用结束后由宿主收掉（`linux_cgroup_run.rs`）。这一层做不出来、
//! 或者收不掉的机器，探测时就算「给不出整组上限」，不换一种读法凑合。

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use tokio::process::Command;

use super::LAUNCHER_CWD;

#[path = "linux_cgroup_probe.rs"]
mod probe;
use probe::probe_system;

/// 记住探测结论的那一份（两条执行路径共用）。
#[path = "linux_cgroup_gate.rs"]
mod gate;
pub(in crate::security::sandbox) use gate::GroupGate;

/// 状态报告里的那一段。
#[path = "linux_cgroup_report.rs"]
mod report;
pub(in crate::security::sandbox) use report::refresh;

/// 每次调用自己的那层 slice：名字、目录、怎么收。
#[path = "linux_cgroup_slice.rs"]
mod slice;
use slice::GroupSlice;

/// 认整组内存超没超限。
#[path = "linux_cgroup_oom.rs"]
mod oom;

/// 一次调用（一个长驻 Worker）带着这一组从起到收。
#[path = "linux_cgroup_run.rs"]
mod run;
pub(crate) use run::WorkerGroup;
pub(in crate::security::sandbox) use run::{supervise, GroupRun};

/// 启动时清上次被强杀留下的 slice。
#[path = "linux_cgroup_sweep.rs"]
mod sweep;
pub(in crate::security::sandbox) use sweep::sweep_system;

/// `systemd-run` 的路径。和 bwrap 一样只认这一个位置，不沿 `PATH` 找。
pub(super) const SYSTEMD_RUN_PATH: &str = "/usr/bin/systemd-run";
/// `systemd-run --user` 靠它找到用户管理器。只进启动器进程的环境，不在 `--env-pass` 里，脚本看不到。
pub(super) const ENV_RUNTIME_DIR: &str = "XDG_RUNTIME_DIR";
/// `systemd-run` 会往后面程序的环境里加这个变量。
const ENV_INVOCATION_ID: &str = "INVOCATION_ID";
/// 调用方自己要传这两个名字的变量时，这次调用不套 scope：同一个名字在启动器的环境里只能有一个值。
const RESERVED_ENV_NAMES: [&str; 2] = [ENV_RUNTIME_DIR, ENV_INVOCATION_ID];
/// `--quiet`：成功时不往 stderr 写东西（stderr 和目标程序共用）。`--collect`：结束后不留单元。
const BASE_ARGS: [&str; 4] = ["--user", "--scope", "--quiet", "--collect"];
const ARG_UNIT: &str = "--unit=";
const ARG_SLICE: &str = "--slice=";
const ARG_LITERAL: &str = "--expand-environment=no";
const OPT_PROPERTY: &str = "-p";
const SEPARATOR: &str = "--";
const PROPERTY_SWAP_OFF: &str = "MemorySwapMax=0";
const PROPERTY_OOM_KILL: &str = "OOMPolicy=kill";
/// CPU 百分比的上限：整台机器。
const CPU_PERCENT_MAX: u32 = 100;

/// 给不出整组上限的原因。和 `PROBE_*` 一样是状态原因码：进日志和状态报告，不是协议错误码。
pub(in crate::security::sandbox) const REASON_SYSTEMD_RUN_MISSING: &str =
    "CGROUP_SYSTEMD_RUN_MISSING";
/// 没有 `XDG_RUNTIME_DIR`，或者它下面没有用户管理器的套接字，或者找不到用户管理器的 cgroup。
pub(in crate::security::sandbox) const REASON_USER_MANAGER_UNREACHABLE: &str =
    "CGROUP_USER_MANAGER_UNREACHABLE";
/// 系统没把 memory 控制器交给用户管理器。
pub(in crate::security::sandbox) const REASON_MEMORY_NOT_DELEGATED: &str =
    "CGROUP_MEMORY_NOT_DELEGATED";
/// 试着起一个 scope 没成。
pub(in crate::security::sandbox) const REASON_SCOPE_REFUSED: &str = "CGROUP_SCOPE_REFUSED";
/// scope 起得来，但参数到目标程序手里变了样。
pub(in crate::security::sandbox) const REASON_ARGS_NOT_VERBATIM: &str = "CGROUP_ARGS_NOT_VERBATIM";
pub(in crate::security::sandbox) const REASON_PROBE_TIMEOUT: &str = "CGROUP_PROBE_TIMEOUT";
/// scope 起得来，但每次调用自己的那层 slice 不在该在的位置，或者收不掉。
pub(in crate::security::sandbox) const REASON_SLICE_UNUSABLE: &str = "CGROUP_SLICE_UNUSABLE";

/// 探到的能力。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::security::sandbox) struct GroupSupport {
    /// 探测时用的那个 `systemd-run`，之后套的也是它。
    pub systemd_run: PathBuf,
    /// 收 slice 用的 `systemctl`（探测时试过收得掉）。
    pub systemctl: PathBuf,
    /// 用户管理器的 cgroup 目录：各次调用的 slice 在它的 `app.slice` 下面。
    pub manager_cgroup: PathBuf,
    /// 用户管理器的运行时目录（探测时宿主的 `XDG_RUNTIME_DIR`）。
    pub runtime_dir: OsString,
    /// cpu 控制器交给了用户：`CPUQuota` 生效。
    pub cpu: bool,
    /// 这个版本认 scope 上的 `OOMPolicy`。
    pub oom_kill: bool,
    /// 这个版本认 `--expand-environment=no`，每次都带。
    pub literal_flag: bool,
}

/// 探测结论：给得出时是探到的能力，给不出时是原因码（上面的 `REASON_*`）。
pub(in crate::security::sandbox) type Verdict = Result<GroupSupport, &'static str>;

/// 一次调用要的整组上限。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::security::sandbox) struct GroupLimits {
    /// 内存上限（字节）。`None` 是这次不设。
    pub memory_bytes: Option<u64>,
    /// CPU 百分比（占整台机器的份额）。`None` 是这次不设。
    pub cpu_percent: Option<u32>,
}

/// 一次调用套的那层 scope：`systemd-run` 和排在启动器前面的参数，还有它所在的那层 slice。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(in crate::security::sandbox) struct Scope {
    systemd_run: PathBuf,
    leading: Vec<OsString>,
    runtime_dir: OsString,
    slice: GroupSlice,
}

impl Scope {
    /// 没有一项能设（都没要，或者要的本机给不出），或者调用方的变量和这一层要用的重名时是 `None`。
    /// `cores` 是机器的核数；`stem` 是这次调用的名字（`slice::next_stem`），scope 和 slice 都用它。
    pub(super) fn plan(
        support: &GroupSupport,
        limits: GroupLimits,
        cores: u32,
        env: &[(OsString, OsString)],
        stem: &str,
    ) -> Option<Self> {
        let properties = properties(support, limits, cores);
        if properties.is_empty() || reserved_name(env).is_some() {
            return None;
        }
        let slice = GroupSlice::new(support, stem);
        let mut leading: Vec<OsString> = BASE_ARGS.iter().map(OsString::from).collect();
        leading.push(format!("{ARG_UNIT}{}", slice::scope_unit(stem)).into());
        leading.push(format!("{ARG_SLICE}{}", slice.name()).into());
        if support.literal_flag {
            leading.push(OsString::from(ARG_LITERAL));
        }
        for property in properties {
            leading.push(OsString::from(OPT_PROPERTY));
            leading.push(OsString::from(property));
        }
        leading.push(OsString::from(SEPARATOR));
        Some(Self {
            systemd_run: support.systemd_run.clone(),
            leading,
            runtime_dir: support.runtime_dir.clone(),
            slice,
        })
    }

    /// 这次调用自己的那层 slice。
    pub(super) fn slice(&self) -> &GroupSlice {
        &self.slice
    }
}

/// 调用方的变量里和这一层要用的重名的那一个（只给名字）。现在调用方的变量名都是宿主代码里写死的，
/// 清单、用户设置、模型的参数都到不了这里，所以正常是 `None`；留着是防以后有人加变量时撞上。
fn reserved_name(env: &[(OsString, OsString)]) -> Option<&'static str> {
    RESERVED_ENV_NAMES
        .into_iter()
        .find(|reserved| env.iter().any(|(name, _)| name == *reserved))
}

/// 给 scope 的属性，顺序固定（改动时同步改 `linux_cgroup_tests.rs`）。
fn properties(support: &GroupSupport, limits: GroupLimits, cores: u32) -> Vec<String> {
    let mut properties = Vec::new();
    if let Some(bytes) = limits.memory_bytes {
        properties.push(format!("MemoryMax={bytes}"));
        properties.push(PROPERTY_SWAP_OFF.to_owned());
        if support.oom_kill {
            properties.push(PROPERTY_OOM_KILL.to_owned());
        }
    }
    if let (true, Some(percent)) = (support.cpu, limits.cpu_percent) {
        let share = u64::from(percent.min(CPU_PERCENT_MAX));
        let quota = share.saturating_mul(u64::from(cores.max(1)));
        properties.push(format!("CPUQuota={quota}%"));
    }
    properties
}

/// 机器的核数（取不到时按 1 算）。
fn machine_cores() -> u32 {
    std::thread::available_parallelism()
        .map_or(1, |count| u32::try_from(count.get()).unwrap_or(u32::MAX))
}

/// 起启动器的命令：程序、参数、工作目录、环境都在这里定，标准流和别的由调用方接着设。
///
/// 有 scope 时 `systemd-run` 排在前面，启动器和它的参数原样跟在后面。环境先清空再放调用方给的：
/// 启动器只把 `--env-pass` 点名的变量转给目标程序，值从它自己的环境里取。
pub(in crate::security::sandbox) fn launcher_command(
    scope: Option<&Scope>,
    launcher: &Path,
    args: Vec<OsString>,
    env: Vec<(OsString, OsString)>,
) -> Command {
    let mut command = match scope {
        None => crate::process::no_window::tokio_command(launcher),
        Some(scope) => {
            let mut command = crate::process::no_window::tokio_command(&scope.systemd_run);
            command.args(&scope.leading).arg(launcher);
            command
        }
    };
    command
        .args(args)
        .current_dir(LAUNCHER_CWD)
        .env_clear()
        .envs(env);
    if let Some(scope) = scope {
        command.env(ENV_RUNTIME_DIR, &scope.runtime_dir);
    }
    command
}

/// 接进两条执行路径以后的用例（假 `systemd-run` 排在假启动器前面）。
#[cfg(test)]
#[path = "linux_cgroup_exec_tests.rs"]
mod exec_tests;
/// 收日志的，和端到端用例（`linux_cgroup_e2e_tests.rs`、`linux_cgroup_memory_e2e_tests.rs`）也用的那一样。
#[cfg(test)]
#[path = "linux_cgroup_test_shared.rs"]
mod test_shared;
/// 假机器。
#[cfg(test)]
#[path = "linux_cgroup_test_support.rs"]
mod test_support;
#[cfg(test)]
pub(in crate::security::sandbox) use test_shared::{FailingRelease, Logs};
#[cfg(test)]
#[path = "linux_cgroup_tests.rs"]
mod tests;
