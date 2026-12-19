//! Linux 后端：经沙箱启动器 `stabledge-sandbox run` 执行（外层 bubblewrap，内层 Landlock 和
//! seccomp，见 `src-tauri/sandbox-launcher/`）。
//!
//! 启动器不在、探测没过、策略里有启动器做不到的要求，一律返回错误。这里没有、以后也不得
//! 加「不经启动器直接执行」的分支。
//!
//! # 怎么结束
//!
//! 启动器的 `run` 会 execve 成 bubblewrap，所以宿主手里的子进程就是外层 bwrap。沙箱里的
//! 进程在自己的会话和进程命名空间里，按进程组发信号够不着它们；这里只结束外层 bwrap，里面
//! 的进程靠 bwrap 的 `--die-with-parent`（启动器固定带）和进程命名空间一起结束。对应的
//! 用例是启动器的 `tests/run_e2e_kill.rs`。
//!
//! 宿主崩溃走同一个机制。`--die-with-parent` 认的父是启动它的那条线程，不是整个宿主进程，
//! 所以必须经 `process::spawn_thread` 的专用线程启动，不能在 tokio 的线程上直接 spawn。
//!
//! # 启动器自己失败
//!
//! 启动器失败时以 125 退出，并在 stderr 写一行 `stabledge-sandbox: SBX_<码>: …`。这一行和
//! 目标程序共用 stderr，目标程序可以伪造，所以认出来之后只做两件事：把这次调用报成失败，
//! 把码记进日志。绝不据此换一种方式重跑（见启动器 `error.rs` 的「使用限制」）。
//!
//! 整行不进日志：可以伪造，说明里还可能带用户的路径。只有一种情形多记一项：码是 `SBX_ARG_UNKNOWN`
//! （启动器不认宿主带的某个选项，说明部分按约定只有选项名）时，选项名的写法校验过了就记进
//! `unknown_option`，好知道是哪个选项对不上。正常情况下走不到这里：探测时已经按契约代数把太旧的
//! 启动器挡掉了（`linux_probe.rs`），走到了说明代数表和实际的参数对不上。
//!
//! # 整组内存超限
//!
//! 这次调用所有进程加起来超了整组内存上限时报 `SANDBOX_MEMORY_LIMIT_EXCEEDED`，不交输出（和超时一样）。
//! 怎么认、怎么收场在 `linux_cgroup_run.rs`；本机给不出整组上限时没有这一项，只剩按进程算的上限。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::runtime::Handle;
use tokio::task::JoinHandle;

use super::linux_args::{build_run_args, SystemRoots};
use super::linux_ca_bundle::{self, resolve_on_disk};
use super::linux_mask::handed_in;
use super::linux_probe::{log_safe_code, ProbeGate};
use super::linux_protected;
use super::linux_resolv_conf::{self, read_link_on_disk};
use super::policy::group_memory_bytes;
use super::protected::ContainedProtected;
use super::status::GroupLimitsReport;
use super::{SandboxCommand, SandboxError, SandboxPolicy};
use crate::process::output::decode_console_bytes;
use crate::process::spawn_thread;
use crate::security::exec::{truncate_at_char_boundary, OneshotOutput};

/// 认启动器自己的报错行（退出码 125 加 stderr 行首）。
#[path = "linux_launcher_failure.rs"]
mod failure;
use failure::launcher_failure;
#[cfg(test)]
use failure::LauncherFailure;

/// 整组资源上限：套在启动器前面的那一层 systemd scope。
#[path = "linux_cgroup.rs"]
mod cgroup;
pub(crate) use cgroup::WorkerGroup;
/// `sweep_system`：应用启动时调一次，清上次留下的整组上限 slice。
pub(super) use cgroup::{launcher_command, sweep_system, GroupGate, GroupLimits};

/// 启动器的安装路径。包里的 AppArmor 配置按这个路径放行它建 user namespace，换个路径
/// 就建不了沙箱，所以不提供改路径的开关。
pub(super) const LAUNCHER_PATH: &str = crate::linux_package_layout::SANDBOX_LAUNCHER;
/// 本次调用的临时目录下、绑到沙箱 `/dev/shm` 的子目录（启动器的 `--shm-dir`）。每次调用
/// 新建，随临时目录一起删。沙箱自带的 `/dev/shm` 在内存里，写进去的内容不受内存上限约束，
/// 所以换成磁盘上的目录。临时目录因此也必须在磁盘上：在内存文件系统上启动器会拒绝
/// （`SBX_SHM_DIR_INVALID`），本次调用失败。Skill 脚本的临时目录为此不放系统临时目录，
/// 见 `skill_script/call_temp.rs`。
pub(super) const SHM_DIR_NAME: &str = ".dev-shm";
/// 启动器进程的工作目录。目标程序的工作目录由 `--cwd` 给，和它无关。
pub(super) const LAUNCHER_CWD: &str = "/";
/// 启动器自身失败的退出码（启动器 `error.rs` 的 `EXIT_LAUNCHER_FAILED`）。
pub(super) const LAUNCHER_FAILED_EXIT: i32 = 125;
/// bubblewrap 自己报错时的行首。启动器没被放行建 user namespace 时就是 bwrap 在报错。
const BWRAP_ERROR_PREFIX: &str = "bwrap: ";
/// 目标程序被信号结束、取不到退出码时报的值，和 macOS 后端一致。
const EXIT_CODE_UNKNOWN: i32 = -1;
/// 主进程退出后等输出读完的时限。沙箱里的进程此时都已结束，管道随即关闭；等不到说明
/// 有进程还握着管道，按失败处理，不无限等。
const OUTPUT_DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
const READ_CHUNK_BYTES: usize = 8192;
/// 比上限多留的字节：留下的比上限长，后面的截断才看得出输出超了上限。数值和 macOS 后端一致。
const OVERFLOW_MARGIN_BYTES: usize = 4;
const STDOUT_TRUNCATED_SUFFIX: &str = "\n... [output truncated]";
const STDERR_TRUNCATED_SUFFIX: &str = "\n... [stderr truncated]";

/// 探测结论整个进程共用一份：一次性调用（本文件）和长驻 Worker（`linux_worker.rs`）都看它。
pub(super) static PROBE_GATE: ProbeGate = ProbeGate::new();
/// 整组资源上限给不给得出，也是整个进程共用一份结论，两条路都看它。
pub(super) static GROUP_GATE: GroupGate = GroupGate::new();

/// 状态查询用（`linux_status.rs`）：重新探一次整组上限，结论写回上面那一份。
pub(super) async fn refresh_group_limits() -> GroupLimitsReport {
    cgroup::refresh(&GROUP_GATE).await
}

/// 测试用：已经定为「本机给不出」的整组上限结论。配假启动器的用例用它，不去碰本机真的 `systemd-run`。
#[cfg(test)]
pub(super) fn no_groups() -> GroupGate {
    let groups = GroupGate::new();
    groups.settle(Err(cgroup::REASON_SYSTEMD_RUN_MISSING));
    groups
}

/// `contained`：共用检查算出来的、被可写根包住的受保护目录，并进名单一起遮（`linux_protected.rs`）。
pub(super) async fn execute(
    command: SandboxCommand,
    policy: &SandboxPolicy,
    contained: &[ContainedProtected],
) -> Result<OneshotOutput, SandboxError> {
    let protected = linux_protected::registered_with(contained)?;
    let launcher = Path::new(LAUNCHER_PATH);
    let (gate, groups) = (&PROBE_GATE, &GROUP_GATE);
    execute_guarded(launcher, gate, groups, protected, command, policy).await
}

/// 测试用：启动器和探测结论换成给的，没有要护住的目录，不套整组上限。
#[cfg(test)]
pub(super) async fn execute_with(
    launcher: &Path,
    gate: &ProbeGate,
    command: SandboxCommand,
    policy: &SandboxPolicy,
) -> Result<OneshotOutput, SandboxError> {
    let groups = no_groups();
    execute_guarded(launcher, gate, &groups, Some(Vec::new()), command, policy).await
}

/// `protected` 是脚本不该碰到的目录（`linux_protected.rs`），落在交进沙箱的路径下面的让启动器遮住；
/// `None` 是名单还没登记，不执行。`groups` 是整组资源上限给不给得出的结论（`linux_cgroup.rs`）。
pub(super) async fn execute_guarded(
    launcher: &Path,
    gate: &ProbeGate,
    groups: &GroupGate,
    protected: Option<Vec<PathBuf>>,
    mut command: SandboxCommand,
    policy: &SandboxPolicy,
) -> Result<OneshotOutput, SandboxError> {
    if !launcher.is_file() {
        return Err(gate.launcher_missing());
    }
    gate.ensure_usable(launcher).await?;
    let Some(protected) = protected else {
        tracing::warn!("要护住的目录还没登记，沙箱调用不执行");
        return Err(SandboxError::Setup);
    };
    // 带联网的调用：把系统的根证书文件交给脚本（见 `linux_ca_bundle.rs`）。不联网的不动。
    linux_ca_bundle::apply(&mut command, &policy.network, resolve_on_disk);

    let shm_dir = policy.temp_root.join(SHM_DIR_NAME);
    std::fs::create_dir(&shm_dir).map_err(|_| SandboxError::Setup)?;
    let mut system = SystemRoots::detect(Path::exists);
    // 带联网的调用：`/etc/resolv.conf` 指到沙箱外的文件时，把那一个文件只读交进去（见
    // `linux_resolv_conf.rs`）。不联网的不动。
    linux_resolv_conf::apply(&mut system, policy, read_link_on_disk, resolve_on_disk);
    let roots = handed_in(policy, &system);
    let masks = linux_protected::masks_for(protected, roots).await?;
    let args = build_run_args(&command, policy, &system, &shm_dir, &masks);

    // 整组上限：CPU 照策略给；内存由每进程上限推出来（`policy.rs`），按进程算的那一项照旧在启动器的参数里。
    let per_process = u64::try_from(policy.memory_bytes).unwrap_or(u64::MAX);
    let limits = GroupLimits {
        memory_bytes: Some(group_memory_bytes(per_process)),
        cpu_percent: Some(policy.cpu_percent),
    };
    let scope = groups.scope_for(limits, &command.env).await;
    // 起进程之前就开始盯。后面哪一步提前返回、或者这次调用被取消，它被丢弃时都会把这次的 slice 收掉。
    let runtime = Handle::current();
    let group = scope
        .as_ref()
        .map(|scope| cgroup::GroupRun::start(scope, &runtime));
    let mut launcher_command =
        cgroup::launcher_command(scope.as_ref(), launcher, args, command.env);
    launcher_command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut process = spawn_thread::spawn_tokio(launcher_command)
        .await
        .map_err(|_| SandboxError::Spawn)?;
    let stdout = process.stdout.take().ok_or(SandboxError::Spawn)?;
    let stderr = process.stderr.take().ok_or(SandboxError::Spawn)?;
    let max_output = policy.max_output_bytes;
    let stdout_task = tokio::spawn(read_limited(stdout, max_output));
    let stderr_task = tokio::spawn(read_limited(stderr, max_output));

    let limit = Duration::from_secs(policy.timeout_secs);
    let status = match cgroup::supervise(&mut process, limit, group, groups).await {
        Ok(status) => status,
        Err(error) => {
            // 超时、整组内存超限、等不到：都不交输出。
            stdout_task.abort();
            stderr_task.abort();
            return Err(error);
        }
    };
    let stdout = join_reader(stdout_task).await?;
    let stderr = join_reader(stderr_task).await?;
    let mut stdout = decode_console_bytes(&stdout);
    let mut stderr = decode_console_bytes(&stderr);
    let exit_code = status.code().unwrap_or(EXIT_CODE_UNKNOWN);
    if scope.is_some() && exit_code != 0 {
        // 分不清是 `systemd-run` 自己没起来还是脚本退出非 0：结果照实交回，绝不去掉这一层重跑，
        // 只让下次调用重新探测整组上限。超时被结束的走不到这里，不重新探测。
        groups.invalidate();
    }

    if let Some(failure) = launcher_failure(exit_code, &stderr) {
        gate.invalidate();
        match failure.unknown_option() {
            Some(option) => tracing::warn!(
                reported_code = log_safe_code(failure.code),
                unknown_option = option,
                "沙箱启动器不认宿主带的选项（启动器和应用版本对不上），本次调用按失败处理"
            ),
            None => tracing::warn!(
                reported_code = log_safe_code(failure.code),
                "沙箱启动器报告自身失败，本次调用按失败处理"
            ),
        }
        return Err(SandboxError::Setup);
    }
    if exit_code != 0 && stderr.starts_with(BWRAP_ERROR_PREFIX) {
        // 多半是沙箱没建起来（比如应用运行期间启动器的 AppArmor 放行被停用）。结果照常
        // 交回去，只让下次调用重新探测，探测不过再报不可用。
        gate.invalidate();
    }
    let truncated = truncate_at_char_boundary(&mut stdout, max_output, STDOUT_TRUNCATED_SUFFIX)
        | truncate_at_char_boundary(&mut stderr, max_output, STDERR_TRUNCATED_SUFFIX);
    Ok(OneshotOutput {
        stdout,
        stderr,
        exit_code,
        truncated,
    })
}

async fn join_reader(
    mut task: JoinHandle<std::io::Result<Vec<u8>>>,
) -> Result<Vec<u8>, SandboxError> {
    match tokio::time::timeout(OUTPUT_DRAIN_TIMEOUT, &mut task).await {
        Ok(Ok(Ok(bytes))) => Ok(bytes),
        Ok(_) => Err(SandboxError::Wait),
        Err(_) => {
            task.abort();
            Err(SandboxError::Wait)
        }
    }
}

/// 把管道读到结束，只留下上限以内的部分。超出的照样读走并丢弃，不让目标程序卡在写上。
async fn read_limited<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    limit: usize,
) -> std::io::Result<Vec<u8>> {
    let mut retained = Vec::with_capacity(limit.min(READ_CHUNK_BYTES));
    let mut chunk = [0_u8; READ_CHUNK_BYTES];
    loop {
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            return Ok(retained);
        }
        let remaining = limit
            .saturating_add(OVERFLOW_MARGIN_BYTES)
            .saturating_sub(retained.len());
        retained.extend_from_slice(&chunk[..read.min(remaining)]);
    }
}

#[cfg(test)]
#[path = "linux_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "linux_failure_tests.rs"]
mod failure_tests;

#[cfg(test)]
#[path = "linux_e2e_tests.rs"]
mod e2e_tests;

#[cfg(test)]
#[path = "linux_mask_e2e_tests.rs"]
mod e2e_mask_tests;

/// 配真 `systemd-run` 的整组上限用例。模块名不以 `e2e_` 开头，原因见文件头。
#[cfg(test)]
#[path = "linux_cgroup_e2e_tests.rs"]
mod group_e2e_tests;
