//! 执行（`POST /secure/cli/install/commit`）：凭票据和用户的选择执行安装，再把 CLI 登记进登记表。
//!
//! 顺序：无人值守兜底拒绝（**不碰票据、不执行**）→ thread_id → 取出并作废票据 → 用户拒绝 →
//! 重新解析计划（程序与参数必须与预览逐字相同）→ 同名规则复核 → 全局安装锁（拿不到即失败）→
//! 执行 → 定位 → 登记（新条目一律 `enabled=false`；已有条目只重新检测——但登记路径在内置运行时里时，
//! 改登记到这次装好的新位置，这就是能力页「重新安装到新位置」的落点）。
//!
//! **中断可能留下装了一半的状态**：超时由 `run_oneshot` 回收进程、sidecar 断开时 axum 丢弃本 future
//! （`kill_on_drop` 同样结束安装器）。超时的失败结果带 `partial_install_hint`，提示可以重新安装覆盖。

use super::super::codes::{
    CliError, CliResult, LOCAL_CLI_INSTALL_DENIED, LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
};
use super::super::service::{self, Notify};
use super::super::store;
use super::super::types::{CliToolEntry, CliToolInput, CliToolPatch};
use super::constants::{EXIT_SUCCESS, INSTALL_FAILURE_DETAIL_MAX_CHARS, WINGET_OK_EXIT_CODES};
use super::dto::{CliInstallCommitRequest, CliInstallCommitResponse, InstallDecision};
use super::effects::{Effects, RunError, RunOutput};
use super::package::{failed, InstallMode};
use super::preview::{check_attended, existing_entry_risk, in_old_location, require_thread};
use super::resolve::{plan, InstallEnv};
use super::token::{CliInstallTokenStore, PendingInstall, Take};
use std::path::Path;
use std::time::Instant;

/// 新登记的 CLI 默认不启用（用户已确认，Q250）：用户在能力页打开。
const INSTALLED_CLI_ENABLED: bool = false;

/// 失败结果：错误 + 是否可能留下没装完的文件。
pub(crate) type Failure = (CliError, bool);

fn token_error(message: &str) -> CliError {
    CliError::coded(
        LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
        format!("{message}; run the install preview again"),
    )
}

fn redeem(
    tokens: &CliInstallTokenStore,
    request: &CliInstallCommitRequest,
    now: Instant,
) -> CliResult<PendingInstall> {
    match tokens.take_at(&request.preview_token, &request.thread_id, now) {
        Take::Valid(install) => Ok(install),
        Take::Unknown => Err(token_error("preview token is unknown or already used")),
        Take::Expired => Err(token_error("preview token has expired")),
        Take::ThreadMismatch => Err(token_error("preview token belongs to another conversation")),
    }
}

/// 预览后安装器换了位置（PATH 变了、文件被替换）就不执行。
fn recheck(pending: &PendingInstall, env: &InstallEnv) -> CliResult<()> {
    let fresh = plan(&pending.name, pending.mode, &pending.package, env)?;
    if fresh.program != pending.program || fresh.args != pending.args {
        return Err(failed(
            "the installer command changed since the preview; run the install preview again",
        ));
    }
    Ok(())
}

fn tail(text: &str) -> String {
    let chars: Vec<char> = text.trim().chars().collect();
    let start = chars.len().saturating_sub(INSTALL_FAILURE_DETAIL_MAX_CHARS);
    chars[start..].iter().collect()
}

fn exit_ok(mode: InstallMode, exit_code: i32) -> bool {
    exit_code == EXIT_SUCCESS
        || (mode == InstallMode::Winget && WINGET_OK_EXIT_CODES.contains(&exit_code))
}

/// 执行结果 → 成功或失败（超时带「可能没装完」）。推荐目录一键安装也用它。
pub(crate) fn judge(
    mode: InstallMode,
    outcome: Result<RunOutput, RunError>,
) -> Result<(), Failure> {
    match outcome {
        Ok(out) if exit_ok(mode, out.exit_code) => Ok(()),
        Ok(out) => {
            let detail = if out.stderr.trim().is_empty() {
                tail(&out.stdout)
            } else {
                tail(&out.stderr)
            };
            Err((
                failed(format!(
                    "installer exited with code {}: {detail}",
                    out.exit_code
                )),
                false,
            ))
        }
        Err(RunError::Timeout(secs)) => Err((
            failed(format!("installer timed out after {secs}s and was stopped")),
            true,
        )),
        Err(RunError::Spawn(message)) => Err((
            failed(format!("installer failed to start: {message}")),
            false,
        )),
    }
}

fn find(entries: Vec<CliToolEntry>, name: &str) -> CliResult<CliToolEntry> {
    entries
        .into_iter()
        .find(|entry| entry.name == name)
        .ok_or_else(|| CliError::not_found(name))
}

fn input(name: &str, path: Option<String>, npx_spec: Option<String>) -> CliToolInput {
    CliToolInput {
        name: name.to_owned(),
        path,
        summary: None,
        secret_env_names: None,
        npx_ignore_scripts: npx_spec.as_ref().map(|_| true),
        npx_spec,
    }
}

fn path_patch(path: String) -> CliToolPatch {
    CliToolPatch {
        path: Some(path),
        summary: None,
        secret_env_names: None,
        npx_spec: None,
        npx_ignore_scripts: None,
    }
}

/// 登记：已有同名条目只重新检测（不改来源、path、enabled）；否则新增一条停用的条目。
/// `relocate`：已有条目在旧位置，且这次定位到了新装的文件时，path 改到新位置（enabled 不变）。
/// 推荐目录一键安装登记后再由 `catalog::register::bind` 写 `catalog_id` 与 `enabled`。
pub(crate) async fn register(
    user_root: &Path,
    pending: &PendingInstall,
    located: Option<String>,
    (existed, relocate): (bool, bool),
    notify: &impl Notify,
) -> CliResult<CliToolEntry> {
    let name = pending.name.as_str();
    let entries = if let Some(path) = located.clone().filter(|_| existed && relocate) {
        service::update(user_root, name, path_patch(path), notify).await?
    } else if existed {
        service::redetect(user_root, Some(name), notify).await?
    } else {
        let npx_spec = (pending.mode == InstallMode::Npx).then(|| pending.package.clone());
        let input = input(name, located, npx_spec);
        service::add_with_enabled(user_root, input, INSTALLED_CLI_ENABLED, notify).await?
    };
    find(entries, name)
}

async fn run(
    user_root: &Path,
    tokens: &CliInstallTokenStore,
    request: &CliInstallCommitRequest,
    effects: &impl Effects,
    notify: &impl Notify,
    now: Instant,
) -> Result<CliInstallCommitResponse, Failure> {
    let plain = |error: CliError| (error, false);
    check_attended(request.unattended.as_ref()).map_err(plain)?;
    require_thread(&request.thread_id).map_err(plain)?;
    let pending = redeem(tokens, request, now).map_err(plain)?;
    tracing::info!(
        approval_id = request.approval.approval_id.as_deref().unwrap_or_default(),
        thread_id = %request.thread_id,
        decision = ?request.approval.decision,
        mode = ?pending.mode,
        "cli install commit"
    );
    if request.approval.decision == InstallDecision::Deny {
        let message = format!("the user declined to install `{}`", pending.name);
        return Err(plain(CliError::coded(LOCAL_CLI_INSTALL_DENIED, message)));
    }
    let env = effects.env();
    recheck(&pending, &env).map_err(plain)?;
    let existing = store::load(user_root).map_err(plain)?;
    let existed = existing.iter().find(|entry| entry.name == pending.name);
    existing_entry_risk(pending.mode, existed, &env).map_err(plain)?;
    let relocate = existed.is_some_and(|entry| in_old_location(entry, &env));
    let existed = (existed.is_some(), relocate);
    if pending.mode == InstallMode::Npx {
        let entry = register(user_root, &pending, None, existed, notify)
            .await
            .map_err(plain)?;
        return Ok(CliInstallCommitResponse::Ok {
            installed: false,
            version: entry.version,
            path: entry.path,
            npx: true,
        });
    }
    let Ok(_guard) = effects.install_lock().try_lock() else {
        return Err(plain(failed(
            "another CLI install is running; try again after it finishes",
        )));
    };
    let program = Path::new(&pending.program);
    judge(pending.mode, effects.run(program, &pending.args).await)?;
    let located = effects.locate(&pending.name, pending.mode, program).await;
    let entry = register(user_root, &pending, located, existed, notify)
        .await
        .map_err(plain)?;
    Ok(CliInstallCommitResponse::Ok {
        installed: true,
        version: entry.version,
        path: entry.path,
        npx: false,
    })
}

/// 业务错误一律折成 `status:"error"`；`now` 可注入（测试票据过期）。
pub async fn commit(
    user_root: &Path,
    tokens: &CliInstallTokenStore,
    request: &CliInstallCommitRequest,
    effects: &impl Effects,
    notify: &impl Notify,
    now: Instant,
) -> CliInstallCommitResponse {
    run(user_root, tokens, request, effects, notify, now)
        .await
        .unwrap_or_else(|(error, partial)| CliInstallCommitResponse::failed(error, partial))
}
