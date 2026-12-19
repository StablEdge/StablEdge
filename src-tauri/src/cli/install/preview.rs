//! 预览（`POST /secure/cli/install/preview`）：校验、定位安装器、套模板、评估风险，签发一次性票据。
//!
//! 顺序：无人值守兜底拒绝 → thread_id → 安装方式 → 安装计划（含这台机器上没有的来源拒绝）→ 同名条目规则 →
//! 风险码 → 签票。预览不执行任何安装器、不写登记表。
//!
//! 同名条目（用户已确认，Q250）：
//! - npx 方式且已有同名条目 → 直接 `LOCAL_CLI_INSTALL_FAILED`，不签票；
//! - 已有条目有 path 或是 npx 来源 → 放行，风险码加 `existing_entry_kept`（安装后只重新检测，不改原登记）；
//! - 已有条目是本机路径且 path 为空 → 放行、不加提示（安装后重新检测，enabled 不变）；
//! - 已有条目的 path 在内置运行时里（旧位置）→ 放行、不加提示（安装后改登记到新位置，enabled 不变）。

use super::super::codes::{CliError, CliResult, LOCAL_CLI_INSTALL_UNATTENDED_DENIED};
use super::super::store;
use super::super::types::CliToolEntry;
use super::constants::RISK_EXISTING_ENTRY_KEPT;
use super::dto::{CliInstallPreviewRequest, CliInstallPreviewResponse, InstallSource};
use super::package::{failed, mode_of, InstallMode};
use super::resolve::{plan, InstallEnv};
use super::template;
use super::token::CliInstallTokenStore;
use crate::mcp::gateway_types::Unattended;
use crate::runtime_path::is_in_bundled_runtime;
use crate::sac::SacState;
use std::path::Path;

pub(super) fn unattended_denied() -> CliError {
    CliError::coded(
        LOCAL_CLI_INSTALL_UNATTENDED_DENIED,
        "installing CLI tools is not allowed in unattended mode",
    )
}

/// 无人值守兜底：请求里只要带了 `unattended` 就拒绝（sidecar 已先拒绝，这里再守一道）。
pub(super) fn check_attended(unattended: Option<&Unattended>) -> CliResult<()> {
    match unattended {
        Some(_) => Err(unattended_denied()),
        None => Ok(()),
    }
}

pub(super) fn require_thread(thread_id: &str) -> CliResult<()> {
    if thread_id.trim().is_empty() {
        return Err(failed("thread_id is required"));
    }
    Ok(())
}

/// 已有条目的登记路径是否在内置运行时里（应用升级会被覆盖的旧位置）。是的话 commit 会改登记到
/// 新装的文件，所以不提示「保留原条目」。
pub(crate) fn in_old_location(entry: &CliToolEntry, env: &InstallEnv) -> bool {
    let located = env.resource_dir.as_deref().zip(entry.path.as_deref());
    entry.npx_spec.is_none()
        && located.is_some_and(|(res, path)| is_in_bundled_runtime(Path::new(path), res))
}

/// 同名条目规则；返回要追加的风险码。
pub(super) fn existing_entry_risk(
    mode: InstallMode,
    existing: Option<&CliToolEntry>,
    env: &InstallEnv,
) -> CliResult<Option<&'static str>> {
    let Some(entry) = existing else {
        return Ok(None);
    };
    if mode == InstallMode::Npx {
        return Err(failed(format!(
            "a CLI named `{}` is already registered; npx mode cannot replace it. \
             Use another name, or ask the user to edit the existing entry in Abilities › CLI",
            entry.name
        )));
    }
    let kept = entry.path.is_some() || entry.npx_spec.is_some();
    Ok((kept && !in_old_location(entry, env)).then_some(RISK_EXISTING_ENTRY_KEPT))
}

/// pip / npm 从包仓库取回的扩展模块没有可信签名，SAC 开着时加载会被拦；winget 装的是发行方自己的安装器。
fn sac_risk(mode: InstallMode, state: SacState) -> Option<&'static str> {
    if mode == InstallMode::Winget {
        return None;
    }
    crate::sac::install_risk_for(state)
}

fn source_of(mode: InstallMode) -> InstallSource {
    match mode {
        InstallMode::Winget => InstallSource::Winget,
        InstallMode::NpmGlobal | InstallMode::Npx => InstallSource::Npm,
        InstallMode::Pip => InstallSource::Pip,
        InstallMode::System => InstallSource::System,
    }
}

fn run(
    user_root: &Path,
    tokens: &CliInstallTokenStore,
    request: &CliInstallPreviewRequest,
    env: &InstallEnv,
) -> CliResult<CliInstallPreviewResponse> {
    check_attended(request.unattended.as_ref())?;
    require_thread(&request.thread_id)?;
    let mode = mode_of(request.source, request.npm_mode)?;
    let pending = plan(&request.name, mode, &request.package, env)?;
    let entries = store::load(user_root)?;
    let existing = entries.iter().find(|entry| entry.name == request.name);
    let mut risk: Vec<String> = template::risk(mode, env.run_scripts)
        .into_iter()
        .map(str::to_owned)
        .collect();
    risk.extend(existing_entry_risk(mode, existing, env)?.map(str::to_owned));
    risk.extend(sac_risk(mode, crate::sac::current()).map(str::to_owned));
    let (command, args) = (pending.program.clone(), pending.args.clone());
    // 宿主风险码在预览时冻结，审批核验不信任 sidecar 回传。
    let preview_token = tokens.issue_with_risk(&request.thread_id, pending, risk.clone());
    Ok(CliInstallPreviewResponse::Ok {
        preview_token,
        command,
        args,
        source: source_of(mode),
        risk,
    })
}

/// 业务错误一律折成 `status:"error"`；鉴权由路由在调用前完成。
pub fn preview(
    user_root: &Path,
    tokens: &CliInstallTokenStore,
    request: &CliInstallPreviewRequest,
    env: &InstallEnv,
) -> CliInstallPreviewResponse {
    run(user_root, tokens, request, env).unwrap_or_else(Into::into)
}

#[cfg(test)]
mod sac_tests {
    use super::*;
    use crate::sac::RISK_SAC_BLOCKS_NEW_MODULES;

    #[test]
    fn registry_installs_warn_only_when_sac_is_on() {
        for mode in [InstallMode::Pip, InstallMode::NpmGlobal, InstallMode::Npx] {
            assert_eq!(
                sac_risk(mode, SacState::On),
                Some(RISK_SAC_BLOCKS_NEW_MODULES)
            );
            for state in [SacState::Off, SacState::Evaluation, SacState::NotApplicable] {
                assert_eq!(sac_risk(mode, state), None);
            }
        }
        assert_eq!(sac_risk(InstallMode::Winget, SacState::On), None);
    }
}
