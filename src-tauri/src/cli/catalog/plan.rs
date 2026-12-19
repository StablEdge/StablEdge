//! 目录条目 → 安装计划（§2.3 第 2 步）：锁精确版本，复用 `cli_install` 的 [`resolve::plan`]
//! （包名校验、安装器定位、模板、批处理参数检查、安装器白名单），纯函数、不执行。
//!
//! - npm：`<package>@<version>` 全局安装到应用自有 prefix（不走 npx）；
//! - winget：模板末尾追加 `--version <version>`（`resolve::plan` 不带版本，winget 包名里也不许 `@`）；
//! - pip：现有包名校验不接受版本约束，目录里暂不登记 pip 条目，遇到即拒绝。

use super::super::codes::{CliError, CliResult, LOCAL_CLI_INSTALL_FAILED};
use super::super::install::dto::{InstallSource, NpmMode};
use super::super::install::package::{mode_of, InstallMode};
use super::super::install::resolve::{self, source_name, InstallEnv};
use super::super::install::template;
use super::super::install::token::PendingInstall;
use super::constants::{NPM_VERSION_JOINER, WINGET_VERSION_FLAG};
use super::types::{CliCatalogEntry, CliCatalogPlanView};
use super::version;

/// 一键安装的完整计划：要执行的程序与参数、安装时追加的环境变量、风险码。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogPlan {
    pub catalog_id: String,
    pub pending: PendingInstall,
    pub install_env: Vec<(String, String)>,
    pub risk: Vec<&'static str>,
}

pub(super) fn failed(message: impl Into<String>) -> CliError {
    CliError::coded(LOCAL_CLI_INSTALL_FAILED, message)
}

/// 目录条目一律用全局安装：npm 显式传 `Global`，其他来源不带 npm 方式。
pub(super) fn mode(source: InstallSource) -> CliResult<InstallMode> {
    let npm_mode = (source == InstallSource::Npm).then_some(NpmMode::Global);
    mode_of(source, npm_mode)
}

/// 交给 `resolve::plan` 的包名：npm 带版本，winget 只有包 id。
pub fn package_arg(entry: &CliCatalogEntry, mode: InstallMode) -> CliResult<String> {
    match mode {
        InstallMode::NpmGlobal => Ok(format!(
            "{}{NPM_VERSION_JOINER}{}",
            entry.package, entry.version
        )),
        InstallMode::Winget => Ok(entry.package.clone()),
        InstallMode::Pip | InstallMode::Npx | InstallMode::System => Err(failed(format!(
            "catalog entry `{}` uses an install mode that cannot lock an exact version",
            entry.id
        ))),
    }
}

pub fn plan(entry: &CliCatalogEntry, env: &InstallEnv) -> CliResult<CatalogPlan> {
    if !version::is_exact(&entry.version) {
        return Err(failed(format!(
            "catalog entry `{}` does not lock an exact version",
            entry.id
        )));
    }
    let mode = mode(entry.source)?;
    let package = package_arg(entry, mode)?;
    let mut pending = resolve::plan(&entry.bin, mode, &package, env)?;
    if mode == InstallMode::Winget {
        pending.args.push(WINGET_VERSION_FLAG.to_owned());
        pending.args.push(entry.version.clone());
    }
    let install_env = entry
        .install_env
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    Ok(CatalogPlan {
        catalog_id: entry.id.clone(),
        pending,
        install_env,
        risk: template::risk(mode, env.run_scripts),
    })
}

/// 给界面展示的计划：环境变量只给名字。
pub fn view(entry: &CliCatalogEntry, plan: &CatalogPlan) -> CliCatalogPlanView {
    CliCatalogPlanView {
        catalog_id: plan.catalog_id.clone(),
        command: plan.pending.program.clone(),
        args: plan.pending.args.clone(),
        source: source_name(plan.pending.mode).to_owned(),
        version: entry.version.clone(),
        install_env_names: plan
            .install_env
            .iter()
            .map(|(key, _)| key.clone())
            .collect(),
        risk: plan.risk.iter().map(|code| (*code).to_owned()).collect(),
    }
}
