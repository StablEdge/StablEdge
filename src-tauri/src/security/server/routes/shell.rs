//! `/secure/shell/execute` 路由。

pub(crate) mod exec_error;
mod issue_profile;
mod oneshot_command;
mod oneshot_output;
mod response;

use oneshot_command::{
    build_oneshot_command, has_unsafe_powershell_python_c, POWERSHELL_PYTHON_C_QUOTING_ERROR,
};
pub(crate) use response::{ShellExecOutcome, ShellExecResponse, ShellPersistentResponse};

use super::super::shell_policy;
use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::exec::clamp_shell_timeout;
use crate::security::fs_guard::FileSecurityGuard;
use crate::security::redaction::{redact_and_truncate, redact_display};
use crate::security::secret_env::inject;
use crate::security::user_config::AccessScope;
use crate::terminal::outcome::ShellOutcome;
use crate::terminal::{CreateParams, TerminalKind, TerminalOwner, TerminalShellKind};
use axum::{extract::State, Json};
use serde::Deserialize;
use std::sync::atomic::Ordering;

/// SSH 远程 oneshot（[`super::shell_remote`]）stdout / stderr 的展示截断上限（字节）。
/// 远端不落盘，超出部分直接丢弃，所以仍给足 32KB；本地 oneshot 有全文日志兜底，
/// 改用 [`oneshot_output::LOCAL_SPILL_LIMITS`] 的小窗口。真源在 [`crate::security::exec`]。
pub(super) const SHELL_OUTPUT_MAX_BYTES: usize = crate::security::exec::SHELL_OUTPUT_MAX_BYTES;

/// `shell_execute` 的执行模式（零魔法值，与 Python 工具层对齐）。
pub(crate) mod modes {
    /// 一次性执行：等待完成 / 超时后回收进程，不登记 session。
    pub const ONESHOT: &str = "oneshot";
    /// 常驻：创建带 `shell_id` 的长寿命 session，立即返回，不等待结束。
    pub const PERSISTENT: &str = "persistent";
}

#[derive(Deserialize)]
pub(crate) struct ShellExecRequest {
    command: String,
    timeout: Option<u64>,
    thread_id: Option<String>,
    /// `"oneshot"`（默认）或 `"persistent"`。详见 [`modes`]。
    mode: Option<String>,
    /// agent 可选指定 shell（`"power_shell"` / `"cmd"`）；缺省回退系统设置默认，
    /// 再回退平台默认（Windows = PowerShell）。见 [`crate::terminal::settings`]。
    shell: Option<String>,
    /// 可选工作目录。联调组中推荐传 `成员名:/相对目录`：宿主据成员类型在
    /// 本机或对应 SSH 主机执行。缺省时使用该对话绑定工作区的主成员根。
    working_directory: Option<String>,
    /// 本地 oneshot 的实时输出缓冲键（agent 的 `tool_call_id`），前端据此在
    /// 命令结束前拉取增量；缺省不登记。见 [`crate::security::exec_live`]。
    live_id: Option<String>,
    /// 要注入的密钥变量名（见 [`crate::security::secret_env`]）；本地与 SSH 远端 oneshot。
    #[serde(default)]
    secret_env: Vec<String>,
    /// 要整组注入的密钥变量组名（Q-84，大小写不敏感）；在下方一切校验之前展开进 `secret_env`。
    #[serde(default)]
    secret_group: Vec<String>,
}

/// `POST /secure/shell/execute` — 在用户 CWD 中执行 shell 命令。
///
/// `mode="oneshot"`（默认）一次性执行后回收；`mode="persistent"` 创建带
/// `shell_id` 的常驻 session（见 [`crate::terminal`]）。两种模式都先经过下面
/// 同一组安全校验（私有数据引用 / Sidecar 自保护 / Restricted 黑名单 /
/// 产品目录），不允许 persistent 绕过任何一项。
///
/// 激活 SSH 远程工作区时，两种模式都分流到远端执行（见
/// [`super::shell_remote`]）：oneshot 走 exec 通道，persistent 走
/// `TerminalKind::Ssh` 常驻会话——命令落远端服务器，不会静默落宿主本机。
/// 超时 / 起不来的错误体带 `outcome`（见 [`exec_error`]）。
pub(crate) async fn shell_execute(
    state: State<SecurityState>,
    req: Json<ShellExecRequest>,
) -> Result<Json<ShellExecOutcome>, exec_error::ShellExecError> {
    Ok(shell_execute_inner(state, req).await?)
}

async fn shell_execute_inner(
    State(state): State<SecurityState>,
    Json(mut req): Json<ShellExecRequest>,
) -> Result<Json<ShellExecOutcome>, SecurityError> {
    let groups = std::mem::take(&mut req.secret_group);
    req.secret_env = super::secret_env::expand_groups(
        &state,
        req.thread_id.as_deref(),
        &req.secret_env,
        &groups,
    )
    .await?;
    if shell_policy::contains_project_instruction_path(&req.command) {
        return Err(SecurityError::Unauthorized(
            shell_policy::RULE_PROPOSAL_BYPASS_ERROR.to_string(),
        ));
    }
    let kind = crate::issues::gate::ShellLaunch::of(req.mode.as_deref() == Some(modes::PERSISTENT));
    let exec_pass = issue_profile::guard_shell(&state, &req, kind).await?;
    let remote_target = super::file_remote::try_remote(
        &state,
        req.working_directory.as_deref().unwrap_or("."),
        req.thread_id.as_deref(),
    )
    .await;
    let local_requested_path = if remote_target.is_none() {
        match req.working_directory.as_deref() {
            Some(requested) => Some(
                super::super::extractors::resolve_path_with_thread(
                    &state,
                    requested,
                    req.thread_id.as_deref(),
                )
                .await?,
            ),
            None => None,
        }
    } else {
        None
    };
    let guard = state.fs_guard.read().await;
    let scope = guard.access_scope_for_thread(req.thread_id.as_deref());

    let cmd_lower = req.command.to_lowercase();
    if FileSecurityGuard::contains_private_data_reference(&cmd_lower) {
        return Err(SecurityError::Validation(
            "Command blocked: references protected private data".into(),
        ));
    }

    // Sidecar 自保护（强制，所有 scope 生效，不可被 prompt 绕过）：拦截会终止
    // 承载本次对话的 Sidecar 自身的命令（按名批量杀 python/uvicorn，或命中
    // Sidecar 运行期 PID）。PID 由宿主经 `SecurityState::sidecar_pid` 实时下发，
    // `0` 表示未就绪 / 已退出。仅本地执行时判定——远程分流的命令落远端服务器，
    // 杀不到宿主 Sidecar，且远端按名清理 python 是合法运维操作。
    if remote_target.is_none() {
        let sidecar_pid = state.sidecar_pid.load(Ordering::Relaxed);
        let sidecar_pid = (sidecar_pid != 0).then_some(sidecar_pid);
        if let Some(hit) = shell_policy::detect_dangerous_process_kill(&req.command, sidecar_pid) {
            tracing::warn!(
                pattern_id = hit.pattern_id,
                hit_sidecar_pid = hit.hit_sidecar_pid,
                "shell_execute blocked: command would terminate StablEdge Sidecar"
            );
            return Err(SecurityError::Validation(
                shell_policy::SELF_PROTECT_ERROR.into(),
            ));
        }
    }

    if let Some(pat) = matches!(scope, AccessScope::Restricted)
        .then(|| shell_policy::restricted_blocked_pattern(&cmd_lower))
        .flatten()
    {
        return Err(SecurityError::Validation(format!(
            "Command blocked in restricted mode: contains '{pat}'"
        )));
    }

    // 产品目录保护：硬保护层（正在运行的可执行文件目录）恒拦；软保护层
    // （dev 源码仓库根 / 应用数据目录）只在用户未把该目录加入白名单时拦。
    // 判定与 `fs_guard::validate_path` 共用 `product_scope`，避免文件通道与
    // 命令通道两套口径。
    let cmd_normalised = cmd_lower.replace('/', "\\");
    if let Some(blocked) = guard.command_blocking_root(&cmd_normalised) {
        return Err(SecurityError::Validation(format!(
            "Command blocked: references protected product directory '{}'. \
             若这是插件源码或开发仓库，请在「设置 > Agent > 产品目录白名单」中加入该目录。",
            blocked.display()
        )));
    }

    let cwd = if remote_target.is_some() {
        // 远端目录不进入本地 PathBuf 校验；这里只给 terminal 日志一个本地锚点。
        guard.cwd_for_thread(req.thread_id.as_deref())
    } else if let Some(effective) = local_requested_path.as_deref() {
        let resolved = guard.validate_path_for_thread(effective, req.thread_id.as_deref())?;
        if !resolved.is_dir() {
            return Err(SecurityError::Validation(format!(
                "working_directory is not a directory: {}",
                req.working_directory.as_deref().unwrap_or(effective)
            )));
        }
        resolved
    } else {
        guard.cwd_for_thread(req.thread_id.as_deref())
    };
    // 日志统一落到对话所属项目根（见 `terminal_log_root_for_thread`），不随命令 cwd 散落。
    let log_root = guard.terminal_log_root_for_thread(&cwd, req.thread_id.as_deref());
    drop(guard);

    // 解析本次该用哪个 shell：agent 显式指定 > 系统设置默认 > 平台默认。
    // oneshot / persistent 共用同一决策，保证 agent 选择在两种模式下一致。
    let requested_shell = req
        .shell
        .as_deref()
        .and_then(TerminalShellKind::from_pref_str);
    let (shell_kind, shell_command_line) =
        crate::terminal::settings::resolve_shell(&state.user_root(), requested_shell);

    let mode = req.mode.as_deref().unwrap_or(modes::ONESHOT);
    inject::check_mode(
        &req.secret_env,
        remote_target.is_some(),
        mode == modes::ONESHOT,
    )?;

    // SSH 成员：oneshot / persistent 都分流到该成员所属远端；不依赖全局
    // active workspace，因此同一 composite 对话可在多个 SSH 主机间切换。
    if let Some(target) = remote_target {
        let timeout_secs = clamp_shell_timeout(req.timeout);
        return super::shell_remote::execute(
            &state,
            &req.command,
            mode,
            timeout_secs,
            shell_kind,
            log_root,
            target,
            req.thread_id.as_deref(),
            (&req.secret_env, req.live_id.as_deref()),
        )
        .await;
    }

    // PowerShell 不把 `\"` 当作双引号转义；这类 POSIX 写法会提前闭合 `python -c`
    // 参数，剩余文本甚至可能被当成本地 PowerShell 命令执行。复杂 Python 仍通过
    // terminal 运行，但必须走 here-string stdin，不能让错误命令进入 shell。
    if has_unsafe_powershell_python_c(&req.command, shell_kind) {
        return Err(SecurityError::Validation(
            POWERSHELL_PYTHON_C_QUOTING_ERROR.into(),
        ));
    }

    // persistent：创建常驻 session 后立即返回，不在此等待命令结束。
    if mode == modes::PERSISTENT {
        let thread_id = req.thread_id.as_deref().ok_or_else(|| {
            SecurityError::Validation("thread_id is required for persistent agent terminal".into())
        })?;
        let info = state
            .terminal
            .create_logged_at(
                CreateParams {
                    owner: TerminalOwner::Agent,
                    kind: TerminalKind::Local,
                    shell: shell_kind,
                    shell_command_line,
                    command: req.command.clone(),
                    cwd: cwd.clone(),
                    // 本分支只处理本地工作区（远程已在上方分流到 shell_remote）。
                    remote: None,
                },
                &log_root,
            )
            .await?;
        state
            .terminal
            .bind_agent_thread(&info.shell_id, thread_id)
            .await?;
        let read = state.terminal.read(&info.shell_id).await?;
        tracing::info!(
            shell_id = %info.shell_id,
            "shell_execute(persistent): created terminal session cwd={}",
            redact_display(cwd.display())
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

    let timeout_secs = clamp_shell_timeout(req.timeout);
    let office_before = req
        .thread_id
        .as_deref()
        .map(|_| crate::office_version::collect_shell_office_snapshots(&cwd, &req.command))
        .unwrap_or_default();

    // agent shell runtime：把安装包内置的 Python / Node / Git 前置注入**子进程** PATH，
    // 让 `python` / `pip` / `node` / `npm` / `npx` / `git` 命中内置完整运行时，新电脑 /
    // 无对应环境的用户也能直接用；npm 全局 prefix 指向 `runtime/npm-global`，`npm i -g` 不再
    // 落进安装目录。只作用于本子进程，不改宿主、系统 PATH 与 npm 配置（见 `runtime_path`）。
    let agent_env =
        crate::runtime_path::agent_shell_env_from_host(&state.resource_dir, &state.user_root());

    tracing::info!(
        secret_env = ?req.secret_env,
        "shell_execute: timeout={}s cwd={} cmd={}",
        timeout_secs,
        redact_display(cwd.display()),
        redact_and_truncate(&req.command, 200)
    );

    let (mut cmd, ps_status) = build_oneshot_command(shell_kind, &req.command);
    cmd.current_dir(&cwd)
        .envs(agent_env.iter().cloned())
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1");
    // shell_execute 只服务 Agent；子代理在沙箱里自己跑的 git 也要能检出超过 MAX_PATH 的路径。
    cmd.envs(crate::terminal::git_env::agent_git_env_from_process(
        crate::terminal::TerminalOwner::Agent,
    ));
    // GH_TOKEN / GITLAB_TOKEN 取自代码托管账号（首次注入需用户授权），其余取自密钥环境变量。
    let (names, tokens) = issue_profile::token_env_values(&state, &req, &cwd, &exec_pass).await?;
    let secrets = inject::Injection::prepare(
        &state.keyring,
        &state.account_scope.snapshot(),
        &names,
        tokens,
        &mut cmd,
    )?;
    // 推送阻断注入 → 执行 → 打码 → 推送检查，见 `issue_profile::run_guarded`。
    let (mut out, started_at) = issue_profile::run_guarded(
        (&state, &req, &exec_pass),
        &cwd,
        crate::runtime_path::agent_env_path(&agent_env),
        cmd,
        &secrets,
        timeout_secs,
    )
    .await?;
    let spill = oneshot_output::spill_if_oversized(
        &state.terminal,
        &log_root,
        req.live_id.as_deref(),
        &req.command,
        &mut out,
        oneshot_output::LOCAL_SPILL_LIMITS,
    )
    .await;

    tracing::info!(
        exit_code = out.exit_code,
        elapsed_ms = started_at.elapsed().as_millis(),
        truncated = out.truncated,
        stdout_bytes = out.stdout.len(),
        stderr_bytes = out.stderr.len(),
        "shell_execute finished"
    );

    if let Some(thread_id) = req.thread_id.as_deref() {
        let office_after =
            crate::office_version::collect_shell_office_snapshots(&cwd, &req.command);
        crate::office_version::record_changed_shell_versions(
            &state.user_root(),
            thread_id,
            &office_before,
            &office_after,
        );
    }

    let outcome = oneshot_command::annotate_oneshot(&out, shell_kind, &req.command, ps_status);
    Ok(Json(ShellExecOutcome::OneShot(ShellExecResponse {
        mode: modes::ONESHOT.to_string(),
        stdout: out.stdout,
        stderr: out.stderr,
        outcome,
        exit_code: out.exit_code,
        truncated: out.truncated,
        log_path: spill.as_ref().and_then(|s| s.log_path.clone()),
        stdout_total_bytes: spill.as_ref().map(|s| s.stdout_total_bytes),
        stderr_total_bytes: spill.as_ref().map(|s| s.stderr_total_bytes),
    })))
}
