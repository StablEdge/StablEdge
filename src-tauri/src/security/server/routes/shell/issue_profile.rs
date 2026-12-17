//! oneshot 的执行层推送阻断接入（Q136-C9 P0，逻辑在 [`crate::issues::push_guard`]）。
//!
//! 路由只调 [`run_guarded`]：注入 → 执行 → 打码 → 检查。
//!
//! - [`inject_for`]：会话受任务约束且授权不到推送档时，给子进程注入阻断环境；放在密钥变量注入之后，
//!   `secret_env` 里同名的变量盖不掉它；
//! - [`check_output`]：命令跑完后输出里有哨兵，就补走一次 `gate::guard(PushPr)`（记审计、
//!   转「等我审」），以 `ISSUE_MANDATE_DENIED` 拒绝并附上原始输出。
//!
//! 外部交接任务的一次性放行（Q196）：路由开头 gate 认出、已消费的放行以 [`ExecPass`] 沿同一次调用传到这里，
//! 放行了这条命令的推送时本次不注入、不补检（[`inject_guarded`]）。这里只认传进来的放行，不回库里复查；
//! 同一条命令再跑一次时 gate 认不出已用掉的放行，传进来的是空的，照常注入、拦下。
//!
//! 只管本地 oneshot。SSH 远端（`shell_remote`）不注入，登记为残留风险；常驻终端对受约束会话
//! 已由 `issues::terminal_gate` 整体拒绝（开、写都不行），不需要注入。

use crate::issues::one_shot::ExecPass;
use crate::issues::push_guard::{self, constants as c, PushDenyProfile};
use crate::issues::tier::Tier;
use crate::security::error::SecurityError;
use crate::security::exec::{run_oneshot_live, OneshotError, OneshotOutput, OneshotTimeout};
use crate::security::exec_live::LiveSink;
use crate::security::secret_env::inject::Injection;
use crate::security::secret_env::SecretValue;
use crate::security::server::SecurityState;
use crate::security::shell_timeout::ShellTimeoutDetail;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::time::Instant;

/// 路由开头的任务守门（[`crate::issues::gate::guard_shell_passes`]），返回本次认出的一次性放行，
/// 路由沿同一次调用交给 [`token_env_values`] 与 [`run_guarded`]。
pub(super) async fn guard_shell(
    state: &SecurityState,
    req: &super::ShellExecRequest,
    launch: crate::issues::gate::ShellLaunch,
) -> Result<ExecPass, SecurityError> {
    let thread = req.thread_id.clone();
    // 0.4.7 P3 §3.2 第一道：带本人身份的 CLI 在外部会话（含渠道、缺会话）一律拒，与执行封顶放没放开无关；
    // 本机会话只拒禁用子命令。oneshot / 常驻 / SSH 远端都先过这里。
    let command = req.command.as_str();
    crate::cli::identity_gate::guard_command(state.user_root(), thread.clone(), command).await?;
    // 外部任务执行封顶（Q315）在分档之前：no_exec 下 oneshot / 常驻 / SSH 远端一律不执行。
    let wd = req.working_directory.as_deref().unwrap_or(".");
    let remote = super::super::file_remote::try_remote(state, wd, thread.as_deref()).await;
    let category = exec_category(launch, remote.is_some());
    let origin = crate::issues::exec_cap::ExecOrigin::Agent;
    crate::issues::exec_cap::guard(state.user_root(), thread.clone(), origin, category)
        .await
        .map_err(|denied| SecurityError::Unauthorized(denied.message))?;
    crate::issues::gate::guard_shell_passes(state.user_root(), thread, &req.command, launch)
        .await
        .map_err(SecurityError::Unauthorized)
}

/// shell 请求的执行封顶类别：常驻优先，其次 SSH 远端，其余为本地 oneshot。
pub(crate) fn exec_category(
    launch: crate::issues::gate::ShellLaunch,
    remote: bool,
) -> crate::issues::exec_cap::ExecCategory {
    use crate::issues::exec_cap::ExecCategory;
    match launch {
        crate::issues::gate::ShellLaunch::Persistent => ExecCategory::Persistent,
        crate::issues::gate::ShellLaunch::Oneshot if remote => ExecCategory::Remote,
        crate::issues::gate::ShellLaunch::Oneshot => ExecCategory::OneShot,
    }
}

/// 代码托管令牌取值（[`super::super::cicd::token_env_values`]），带上本次的一次性放行。
pub(super) async fn token_env_values(
    state: &SecurityState,
    req: &super::ShellExecRequest,
    cwd: &Path,
    exec_pass: &ExecPass,
) -> Result<(Vec<String>, Vec<SecretValue>), SecurityError> {
    let thread = req.thread_id.as_deref();
    super::super::cicd::token_env_values(state, &req.secret_env, cwd, thread, exec_pass).await
}

/// 路由入口：按请求的 thread 注入阻断环境（在密钥变量之后），执行、打码，
/// 再做 [`check_output`]。返回打码后的全量输出与开始时刻（结束日志用）。
/// `call` 是本次调用的（状态、请求、路由开头 gate 给的一次性放行）。
pub(super) async fn run_guarded(
    call: (&SecurityState, &super::ShellExecRequest, &ExecPass),
    cwd: &Path,
    path: &OsStr,
    mut cmd: tokio::process::Command,
    secrets: &Injection,
    timeout_secs: u64,
) -> Result<(OneshotOutput, Instant), SecurityError> {
    let (state, req, exec_pass) = call;
    let thread = req.thread_id.as_deref();
    let root = state.user_root();
    let profile = inject_guarded(root, thread, exec_pass, cwd, path, &mut cmd).await;

    // spawn + 超时 + 收集 + 截断统一走 `security::exec::run_oneshot`
    // （P2 抽取，与任务脚本节点共用同一执行核心）；错误映射保持原文案。
    let started_at = Instant::now();
    let live = secrets.live(req.live_id.as_deref().and_then(LiveSink::open));
    // 先收全量、打码，再由 `oneshot_output` 决定是否落盘并截成开头 + 末尾。
    let mut out = run_oneshot_live(cmd, timeout_secs, usize::MAX, live)
        .await
        .map_err(|e| map_oneshot_error(e, secrets, started_at))?;
    secrets.finish(&mut out);
    let (root, profile) = (state.user_root(), profile.as_ref());
    check_output(root, thread, profile, &req.command, &out).await?;
    Ok((out, started_at))
}

/// 失败也要留痕：只记开始行的话，日志里一串重试看不出哪次失败、为何失败。超时行只记秒数、
/// 耗时与部分输出字节数，不记内容；部分输出先打码再带回（与成功路径同一 masker）。
fn map_oneshot_error(e: OneshotError, secrets: &Injection, started_at: Instant) -> SecurityError {
    let elapsed_ms = started_at.elapsed().as_millis();
    match e {
        OneshotError::Spawn(e) => {
            tracing::warn!(elapsed_ms, "shell_execute failed: spawn: {e}");
            SecurityError::SandboxExecution(format!("spawn: {}", e))
        }
        OneshotError::Wait(e) => {
            tracing::warn!(elapsed_ms, "shell_execute failed: wait: {e}");
            SecurityError::SandboxExecution(format!("wait: {}", e))
        }
        OneshotError::Timeout(OneshotTimeout { secs, mut partial }) => {
            secrets.finish(&mut partial);
            let detail = ShellTimeoutDetail::from_partial(secs, partial);
            tracing::warn!(
                elapsed_ms,
                timeout_secs = secs,
                partial_stdout_bytes = detail.stdout.len(),
                partial_stderr_bytes = detail.stderr.len(),
                partial_truncated = detail.truncated,
                "shell_execute timeout"
            );
            SecurityError::ShellTimeout(Box::new(detail))
        }
    }
}

/// 本次调用已带着本人对这条命令推送的一次性放行时不注入（返回 `None`，之后也不补检），
/// 否则同 [`inject_for`]。
pub(super) async fn inject_guarded(
    user_root: PathBuf,
    thread: Option<&str>,
    exec_pass: &ExecPass,
    cwd: &Path,
    path: &OsStr,
    cmd: &mut tokio::process::Command,
) -> Option<PushDenyProfile> {
    if exec_pass.covers_push() {
        tracing::info!("shell_execute: one-shot approval covers this push, block env skipped");
        return None;
    }
    inject_for(user_root, thread, cwd, path, cmd).await
}

/// 探测会话的推送阻断档位，需要时把阻断环境写进 `cmd`。返回值交给 [`check_output`]。
pub(super) async fn inject_for(
    user_root: PathBuf,
    thread: Option<&str>,
    cwd: &Path,
    path: &OsStr,
    cmd: &mut tokio::process::Command,
) -> Option<PushDenyProfile> {
    let profile = push_guard::profile(user_root, thread.map(str::to_owned)).await?;
    let probed = push_guard::probe::probe(cwd, Some(path)).await;
    cmd.envs(profile.env_from_process(&probed));
    tracing::info!(
        code = profile.code,
        probed = probed.len(),
        "shell_execute: push block env injected"
    );
    Some(profile)
}

/// 输出里有执行层拦下推送的标记时，按推送档重校并拒绝；其余情况原样放行。
pub(super) async fn check_output(
    user_root: PathBuf,
    thread: Option<&str>,
    profile: Option<&PushDenyProfile>,
    command: &str,
    out: &OneshotOutput,
) -> Result<(), SecurityError> {
    if profile.is_none() || !push_guard::detect_blocked(&out.stdout, &out.stderr) {
        return Ok(());
    }
    // 与 gate 同一口径：超长命令截断并打上截断标记，一次性放行不认。
    let detail = crate::issues::one_shot_shell::exec_detail(command);
    let thread = thread.map(str::to_owned);
    let message = match crate::issues::gate::guard(user_root, thread, Tier::PushPr, detail).await {
        Err(message) => message,
        // 探测之后授权刚被批准：这次推送仍被环境挡下了，提示重试。
        Ok(()) => format!(
            "{}: 推送被执行层阻断时任务授权已更新，请重试",
            crate::issues::codes::ISSUE_MANDATE_DENIED
        ),
    };
    tracing::warn!(
        exit_code = out.exit_code,
        "shell_execute: exec-layer push blocked"
    );
    Err(SecurityError::Unauthorized(denied_message(&message, out)))
}

fn denied_message(message: &str, out: &OneshotOutput) -> String {
    format!(
        "{message}\n（命令里有推送被执行层拦下；原始输出如下，各保留末尾 {} 个字符）\n[exit_code] {}\n[stdout]\n{}\n[stderr]\n{}",
        c::DENIED_OUTPUT_TAIL_CHARS,
        out.exit_code,
        tail(&out.stdout),
        tail(&out.stderr)
    )
}

fn tail(text: &str) -> String {
    let count = text.chars().count();
    text.chars()
        .skip(count.saturating_sub(c::DENIED_OUTPUT_TAIL_CHARS))
        .collect()
}

#[cfg(test)]
#[path = "issue_profile_tests.rs"]
mod tests;
