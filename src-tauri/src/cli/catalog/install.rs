//! 一键安装（§2.3）：用户在推荐目录里点「安装」就是确认（`ExecOrigin::User`，不签 Agent 审批票据），
//! 宿主按目录数据装锁定版本、登记为启用并记 `catalog_id`。
//!
//! 顺序：登记表里已有同名 CLI、装上了、版本受支持、不在内置运行时旧位置 → 直接绑定（不重装）；
//! 否则 → 计划（复用 `cli_install` 的模板、白名单）→ 全局安装锁（拿不到即失败）→ 执行（叠加
//! `install_env`）→ 定位 → 登记（已有条目且定位到新文件时改登记到新位置）→ 检测版本：
//! 不在支持范围则登记为停用并报 `LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED`，否则启用。
//!
//! 安装器中断可能留下装了一半的文件，与 `cli_install` 相同：重新点安装会覆盖。

use super::super::codes::{CliError, CliResult, LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED};
use super::super::events::catalog_changed;
use super::super::install::commit;
use super::super::install::effects::{Effects, SystemEffects};
use super::super::install::preview::in_old_location;
use super::super::install::resolve::InstallEnv;
use super::super::service::Notify;
use super::super::store;
use super::super::types::{CliToolEntry, CliToolStatus};
use super::plan::{self, failed};
use super::register;
use super::types::{CliCatalogEntry, CliCatalogInstallResult, CliCatalogPlanView};
use super::version;
use std::path::Path;

/// 已登记的同名 CLI 可以直接用：装上了、不是 npx 条目、不在旧位置、版本受支持。
pub fn reusable(tool: &CliToolEntry, entry: &CliCatalogEntry, env: &InstallEnv) -> bool {
    tool.status == CliToolStatus::Installed
        && tool.npx_spec.is_none()
        && !in_old_location(tool, env)
        && version::is_supported(tool.version.as_deref(), &entry.supported)
}

fn unsupported(entry: &CliCatalogEntry, tool: &CliToolEntry) -> CliError {
    let found = tool.version.as_deref().unwrap_or_default();
    CliError::coded(
        LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED,
        format!(
            "`{}` reports version `{found}`, outside the supported range {}; it was registered disabled",
            entry.bin, entry.supported
        ),
    )
}

pub async fn install(
    user_root: &Path,
    entry: &CliCatalogEntry,
    effects: &impl Effects,
    notify: &impl Notify,
) -> CliResult<CliCatalogInstallResult> {
    let env = effects.env();
    let entries = store::load(user_root)?;
    let existing = entries.iter().find(|tool| tool.name == entry.bin);
    if existing.is_some_and(|tool| reusable(tool, entry, &env)) {
        let bound = register::bind(user_root, entry, true, notify).await?;
        return Ok(CliCatalogInstallResult {
            entry: bound,
            installed: false,
        });
    }
    let plan = plan::plan(entry, &env)?;
    let Ok(_guard) = effects.install_lock().try_lock() else {
        return Err(failed(
            "another CLI install is running; try again after it finishes",
        ));
    };
    tracing::info!(catalog_id = %entry.id, mode = ?plan.pending.mode, "cli catalog install");
    let pending = &plan.pending;
    let program = Path::new(&pending.program);
    let outcome = effects
        .run_with_env(program, &pending.args, &plan.install_env)
        .await;
    commit::judge(pending.mode, outcome).map_err(|(error, _partial)| error)?;
    let located = effects.locate(&pending.name, pending.mode, program).await;
    // 用户从目录点了安装：已有条目（旧版本、别处装的）也改登记到这次装好的位置。
    let existed = (existing.is_some(), true);
    let tool = commit::register(user_root, pending, located, existed, notify).await?;
    let supported = version::is_supported(tool.version.as_deref(), &entry.supported);
    let bound = register::bind(user_root, entry, supported, notify).await?;
    if !supported {
        return Err(unsupported(entry, &bound));
    }
    Ok(CliCatalogInstallResult {
        entry: bound,
        installed: true,
    })
}

/// 启动时登记的安装包资源目录（内置 npm 在里面）。
fn resource_dir() -> CliResult<&'static Path> {
    crate::runtime_path::registered_resource_dir()
        .ok_or_else(|| failed("the app resource directory is not known yet; try again"))
}

/// 命令层入口：按目录 id 找条目，用宿主真实环境安装；写成功后广播 `cli_catalog_changed`。
pub async fn install_by_id(
    user_root: &Path,
    catalog_id: &str,
) -> CliResult<CliCatalogInstallResult> {
    let entry = super::find_cli(catalog_id)?;
    let resource_dir = resource_dir()?;
    let effects = SystemEffects {
        resource_dir: resource_dir.to_path_buf(),
        user_root: user_root.to_path_buf(),
    };
    install(user_root, entry, &effects, &catalog_changed).await
}

/// 命令层入口：只算计划给界面展示，不执行。
pub fn plan_by_id(user_root: &Path, catalog_id: &str) -> CliResult<CliCatalogPlanView> {
    plan_with_hash_by_id(user_root, catalog_id).map(|(view, _)| view)
}

/// 计划视图连同冻结计划的哈希（[`PendingInstall::plan_hash`]：方式、包名、程序、参数任一变化都不同）。
/// 纯终端的确认卡显示视图、安装时带回哈希，两种宿主共用（方案 C 支10b）。
///
/// [`PendingInstall::plan_hash`]: super::super::install::token::PendingInstall::plan_hash
pub fn plan_with_hash_by_id(
    user_root: &Path,
    catalog_id: &str,
) -> CliResult<(CliCatalogPlanView, String)> {
    let entry = super::find_cli(catalog_id)?;
    let env = InstallEnv::system(resource_dir()?, user_root);
    let plan = plan::plan(entry, &env)?;
    Ok((plan::view(entry, &plan), plan.pending.plan_hash()))
}
