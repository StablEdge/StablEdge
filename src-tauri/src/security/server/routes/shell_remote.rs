//! `shell_execute` 的 SSH 远程工作区分流（无独立 HTTP 路由，由
//! [`super::shell::shell_execute`] 在安全校验后调用）。
//!
//! - oneshot：经 [`crate::remote::exec`] 在远端开 exec 通道执行，收集
//!   stdout / stderr / exit code；超时语义与本地一致（`SandboxTimeout`）。
//!   带 `secret_env` 时走 [`crate::security::secret_env::remote`]：主机授权与白名单通过后，
//!   值经同一条 exec 通道的 stdin 送达，实时缓冲与最终输出打码。
//! - persistent：走 [`crate::terminal::TerminalSessionManager`] 的
//!   `TerminalKind::Ssh` 后端，agent 拿到 `shell_id` 后 wait / read / write /
//!   kill 与本地 session 完全同构。

use super::super::SecurityState;
use super::file_remote::RemoteTarget;
use super::shell::{modes, ShellExecOutcome, ShellExecResponse, ShellPersistentResponse};
use crate::remote::exec::ExecOutput;
use crate::security::error::SecurityError;
use crate::security::exec::truncate_at_char_boundary;
use crate::security::exec_live::LiveSink;
use crate::security::redaction::redact_and_truncate;
use crate::security::secret_env::{remote as secret_remote, Masker, SecretEnvStore};
use crate::terminal::outcome::{annotate, ShellOutcome};
use crate::terminal::{
    CreateParams, RemoteTerminalTarget, TerminalKind, TerminalOwner, TerminalShellKind,
};
use axum::Json;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// 远端 oneshot 的密钥注入参数：（变量名，实时输出缓冲键）。
pub(super) type SecretArgs<'a> = (&'a [String], Option<&'a str>);

/// 输出截断的提示尾巴（与本地 oneshot 的口径一致）。
const STDOUT_TRUNCATED_SUFFIX: &str = "\n... [output truncated]";
const STDERR_TRUNCATED_SUFFIX: &str = "\n... [stderr truncated]";

fn remote_err(op: &str, e: crate::remote::RemoteError) -> SecurityError {
    SecurityError::SandboxExecution(format!("{op}: {} ({})", e.message, e.code))
}

/// 远程工作区下的 `shell_execute`。调用方已完成全部安全校验。
#[allow(clippy::too_many_arguments)]
pub(super) async fn execute(
    state: &SecurityState,
    command: &str,
    mode: &str,
    timeout_secs: u64,
    shell_kind: TerminalShellKind,
    local_cwd: PathBuf,
    target: RemoteTarget,
    thread_id: Option<&str>,
    (secret_env, live_id): SecretArgs<'_>,
) -> Result<Json<ShellExecOutcome>, SecurityError> {
    let RemoteTarget {
        profile_id,
        path: remote_root,
        ..
    } = target;
    if mode == modes::PERSISTENT {
        let thread_id = thread_id.ok_or_else(|| {
            SecurityError::Validation("thread_id is required for persistent agent terminal".into())
        })?;
        let info = state
            .terminal
            .create(CreateParams {
                owner: TerminalOwner::Agent,
                kind: TerminalKind::Ssh,
                shell: shell_kind,
                shell_command_line: None,
                command: command.to_string(),
                // 本地 cwd 仅作 session 日志锚点；命令在远端 remote_root 下执行。
                cwd: local_cwd,
                remote: Some(RemoteTerminalTarget {
                    profile_id,
                    cwd: remote_root,
                }),
            })
            .await?;
        state
            .terminal
            .bind_agent_thread(&info.shell_id, thread_id)
            .await?;
        let read = state.terminal.read(&info.shell_id).await?;
        tracing::info!(
            shell_id = %info.shell_id,
            "shell_execute(persistent, ssh): created remote terminal session"
        );
        return Ok(Json(ShellExecOutcome::Persistent(
            ShellPersistentResponse {
                mode: modes::PERSISTENT.to_string(),
                shell_id: info.shell_id,
                outcome: ShellOutcome::from_session_status(read.status, read.exit_code),
                status: read.status,
                recent_output: read.output,
                log_path: info.log_path,
            },
        )));
    }

    // 外部任务会话不注入任何 secret_env（Q315，与本地 oneshot 同一判定）。
    let allowed = super::cicd::session_secret_names(state, secret_env, thread_id).await;
    let secret_env = allowed.as_slice();
    tracing::info!(
        profile_id = %profile_id,
        secret_env = ?secret_env,
        "shell_execute(oneshot, ssh): timeout={}s cwd={} cmd={}",
        timeout_secs,
        remote_root,
        redact_and_truncate(command, 200)
    );

    let (output, masker) = if secret_env.is_empty() {
        (
            run_plain(state, &profile_id, &remote_root, command, timeout_secs).await?,
            None,
        )
    } else {
        let ctx = SecretRun {
            profile_id: &profile_id,
            remote_root: &remote_root,
            command,
            timeout_secs,
        };
        let (output, masker) = run_with_secrets(state, ctx, secret_env, live_id).await?;
        (output, Some(masker))
    };

    let mut stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let mut stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    // 先打码再截断：截断点不会切出密钥前缀。
    if let Some(masker) = &masker {
        stdout = masker.apply(&stdout);
        stderr = masker.apply(&stderr);
    }
    let truncated = truncate_at_char_boundary(
        &mut stdout,
        super::shell::SHELL_OUTPUT_MAX_BYTES,
        STDOUT_TRUNCATED_SUFFIX,
    ) | truncate_at_char_boundary(
        &mut stderr,
        super::shell::SHELL_OUTPUT_MAX_BYTES,
        STDERR_TRUNCATED_SUFFIX,
    );

    // 远端一律走 bash / sh：本地的 shell 偏好不生效。
    let outcome = annotate::oneshot(output.exit_code, TerminalShellKind::Bash, command, &stderr);
    Ok(Json(ShellExecOutcome::OneShot(ShellExecResponse {
        mode: modes::ONESHOT.to_string(),
        stdout,
        stderr,
        outcome,
        exit_code: output.exit_code,
        truncated,
        // 远端输出不在本机落盘：terminal_log 只承载本地命令。
        log_path: None,
        stdout_total_bytes: None,
        stderr_total_bytes: None,
    })))
}

/// 超时与连接失败的统一处理：exec 失败大概率是连接已死，作废缓存会话让下次重连；
/// 超时时 drop future 即关闭 channel，远端进程收到 EOF / close。
async fn with_timeout(
    state: &SecurityState,
    profile_id: &str,
    timeout_secs: u64,
    run: impl std::future::Future<Output = Result<ExecOutput, crate::remote::RemoteError>>,
) -> Result<ExecOutput, SecurityError> {
    match tokio::time::timeout(Duration::from_secs(timeout_secs), run).await {
        Ok(Ok(output)) => Ok(output),
        Ok(Err(e)) => {
            state.remote.invalidate(profile_id).await;
            Err(remote_err("ssh exec", e))
        }
        Err(_) => Err(SecurityError::SandboxTimeout(timeout_secs)),
    }
}

async fn run_plain(
    state: &SecurityState,
    profile_id: &str,
    remote_root: &str,
    command: &str,
    timeout_secs: u64,
) -> Result<ExecOutput, SecurityError> {
    let session = state
        .remote
        .session(profile_id)
        .await
        .map_err(|e| remote_err("ssh session", e))?;
    let wrapped = crate::remote::exec::wrap_with_cwd(remote_root, command);
    with_timeout(
        state,
        profile_id,
        timeout_secs,
        crate::remote::exec::run(&session, &wrapped),
    )
    .await
}

struct SecretRun<'a> {
    profile_id: &'a str,
    remote_root: &'a str,
    command: &'a str,
    timeout_secs: u64,
}

/// 带密钥的远端 oneshot：授权 → 白名单 → 识别 shell → 取值 → stdin 送达。
/// 前三步任一不过都不读钥匙串。
async fn run_with_secrets(
    state: &SecurityState,
    ctx: SecretRun<'_>,
    names: &[String],
    live_id: Option<&str>,
) -> Result<(ExecOutput, Arc<Masker>), SecurityError> {
    let scope = state.account_scope.snapshot();
    let record = crate::remote::profile::get_profile(&scope.user_root, ctx.profile_id)
        .map_err(|e| remote_err("ssh profile", e))?;
    let target = secret_remote::target_of(&record);
    secret_remote::authorize(&scope.user_root, ctx.profile_id, &target, names)?;
    let session = state
        .remote
        .session(ctx.profile_id)
        .await
        .map_err(|e| remote_err("ssh session", e))?;
    let shell = secret_remote::detect_shell(&session, &target).await?;
    let secrets = SecretEnvStore::new(&state.keyring, &scope)?.resolve(names)?;
    let masker = Arc::new(Masker::new(&secrets));
    let plan = secret_remote::wrap::build(shell, &secrets, ctx.remote_root, ctx.command);
    drop(secrets);
    let live = live_id.and_then(LiveSink::open).map(|sink| {
        if masker.is_empty() {
            sink
        } else {
            sink.with_masker(masker.clone())
        }
    });
    let mut channel = session
        .open_channel()
        .await
        .map_err(|e| remote_err("ssh channel", e))?;
    let run = secret_remote::channel::run(&mut channel, plan, live.as_ref());
    let output = with_timeout(state, ctx.profile_id, ctx.timeout_secs, run).await?;
    Ok((output, masker))
}

// 截断实现收敛到 `crate::security::exec::truncate_at_char_boundary`（单一
// 来源）：本地 oneshot 与 SSH 远程分流共用同一 UTF-8 边界回退语义，
// 回归测试见 exec 模块。
