//! 安装包随附的内置插件：资源目录 `builtin-plugins/<plugin_id>/` 下放插件源码
//! （`plugin.json` + `payload/`），启动和切换账号时按版本装进当前账号。
//! 来源即安装包本身，不验签名。新装保持停用，由用户自己启用（形态在
//! `flavor::BUILTIN_PLUGINS_ENABLED_ON_INSTALL` 里列的，首次装上后由命令层启用，不授执行策略）；升级时原来已启用、且新清单
//! 没有扩权（`manifest_widening`）就保持启用并保留授权，否则停用并清掉执行策略授权。

use std::path::Path;

use super::installer::{self, InstallError, SOURCE_BUILTIN};
use super::manifest::ManifestError;
use super::pack::{PackError, PluginPackService};
use super::registry::{PluginRecord, PluginRegistry, STATUS_ENABLED, STATUS_UNINSTALLED};
use super::skill;

pub const RESOURCE_DIR: &str = "builtin-plugins";

#[derive(Debug, thiserror::Error)]
pub enum BuiltinError {
    #[error("{0}")]
    Pack(#[from] PackError),
    #[error("{0}")]
    Install(#[from] InstallError),
    #[error("plugin registry read failed: {0}")]
    Registry(#[from] rusqlite::Error),
}

pub struct BuiltinRoots<'a> {
    pub registry: &'a PluginRegistry,
    pub plugin_root: &'a Path,
    pub data_root: &'a Path,
    pub skills_dir: &'a Path,
}

/// 返回本次新装或升级的插件 id；单个插件失败只记日志，不影响其它插件。
pub fn sync(resource_dir: &Path, roots: &BuiltinRoots<'_>) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(resource_dir.join(RESOURCE_DIR)) else {
        return Vec::new();
    };
    let mut changed = Vec::new();
    for source in entries.flatten().map(|entry| entry.path()) {
        if !source.is_dir() {
            continue;
        }
        // 保护清单 §38：macOS 12 / 13 不同步电脑控制（pc-host 需要 macOS 14）。
        #[cfg(target_os = "macos")]
        if macos_gate::skip(&source) {
            continue;
        }
        match sync_one(&source, roots) {
            Ok(Some(plugin_id)) => changed.push(plugin_id),
            Ok(None) => {}
            Err(BuiltinError::Pack(PackError::Manifest(ManifestError::UnsupportedPlatform))) => {}
            Err(error) => tracing::warn!(
                path = %source.display(),
                %error,
                "builtin plugin sync failed"
            ),
        }
    }
    changed
}

fn sync_one(source: &Path, roots: &BuiltinRoots<'_>) -> Result<Option<String>, BuiltinError> {
    let bytes = PluginPackService.build_unsigned(source)?;
    let manifest = installer::manifest_from_zip(&bytes)?;
    let installed = roots.registry.get(&manifest.plugin_id)?;
    if !needs_install(installed.as_ref(), &manifest.version) {
        return Ok(None);
    }
    installer::install_builtin(
        roots.registry,
        roots.plugin_root,
        roots.data_root,
        roots.skills_dir,
        &bytes,
    )?;
    restore_skill_if_enabled(roots, &manifest.plugin_id);
    Ok(Some(manifest.plugin_id))
}

/// 安装流程一律摘掉 Skill 启用标记；升级后仍是启用状态时补回去，否则 Agent 看不到这个 Skill。
/// 包和注册表已经换好，补标记失败只记日志，仍报告已升级，让调用方照常停旧 Worker、广播变更。
fn restore_skill_if_enabled(roots: &BuiltinRoots<'_>, plugin_id: &str) {
    let enabled = match roots.registry.get(plugin_id) {
        Ok(record) => record.is_some_and(|record| record.status == STATUS_ENABLED),
        Err(error) => {
            tracing::warn!(plugin_id, %error, "builtin plugin status read failed after upgrade");
            return;
        }
    };
    if enabled {
        if let Err(error) = skill::set_enabled(roots.skills_dir, plugin_id, true) {
            tracing::warn!(plugin_id, %error, "builtin plugin skill marker restore failed");
        }
    }
}

/// 用户自己装过同 id 的包时不覆盖；只往更高版本升级。
///
/// 卸载只留墓碑（`registry.tombstone`），`source` 列原样保留：
/// - 自装包的墓碑（`source != builtin`）表示用户不要自己那份了，应回到内置版；
/// - 内置版自己的墓碑走下面的版本比较，同版本不装回，尊重用户的卸载。
fn needs_install(installed: Option<&PluginRecord>, bundled: &str) -> bool {
    let Some(record) = installed else {
        return true;
    };
    if record.source != SOURCE_BUILTIN {
        return record.status == STATUS_UNINSTALLED;
    }
    match (
        semver::Version::parse(&record.version),
        semver::Version::parse(bundled),
    ) {
        (Ok(installed), Ok(bundled)) => bundled > installed,
        _ => record.version != bundled,
    }
}

#[cfg(target_os = "macos")]
#[path = "builtin/macos_gate.rs"]
mod macos_gate;

#[cfg(test)]
#[path = "builtin/tests.rs"]
mod tests;
#[cfg(test)]
#[path = "builtin/upgrade_tests.rs"]
mod upgrade_tests;
