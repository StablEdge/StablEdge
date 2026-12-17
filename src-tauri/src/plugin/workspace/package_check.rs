//! 打开已安装插件的界面（工作区、独立窗口、编辑器、顶栏）之前核对包文件。
//!
//! 入口 html 按清单哈希完整校验；清单登记的其余 `payload/ui/*` 只核「在、是普通文件」，
//! 逐个算哈希仍留给加载时的 [`PluginWorkspaceService::asset`]，免得每次打开都把整包读一遍。
//! 杀毒软件删了文件、数据目录被误删或包损坏时，打开直接报 `PackageFilesMissing`，前端给出
//! 「重新安装 / 卸载」；以前照样发 token，iframe 拿到空 body 的 422，界面只剩一片空白。
//! 这里只报告，不改动、不删除插件登记。
//!
//! 工作室预览不走这里：`plugin_studio::preview::open_epoch` 每次都是刚解包并按清单核对过。

use std::collections::BTreeMap;
use std::path::{Component, Path};

use super::verified_read::read_verified;
use super::{PluginWorkspaceError, PluginWorkspaceService, MAX_ASSET_BYTES};
use crate::plugin::layout;
use crate::plugin::registry::PluginRecord;

/// Tauri 命令与 Agent 网关共用的错误码，登记在 `docs/error-codes.md`。
pub const PLUGIN_PACKAGE_FILES_MISSING: &str = "PLUGIN_PACKAGE_FILES_MISSING";

const UI_PREFIX: &str = "payload/ui/";
const ENTRY_NOT_LISTED: &str = "entry_not_listed";
const ENTRY_INVALID: &str = "entry_missing_or_changed";
const FILE_MISSING: &str = "file_missing";
const UNSAFE_PATH: &str = "unsafe_path";

/// 核对失败的原因，只用于日志：`path` 是包内相对路径，不含用户目录。
#[derive(Debug, PartialEq, Eq)]
pub(super) struct PackageProblem {
    pub(super) path: String,
    pub(super) kind: &'static str,
}

impl PluginWorkspaceService {
    /// 已安装插件 `plugin` 以 `entrypoint` 打开界面之前调用。
    pub(super) fn ensure_package_files(
        &self,
        plugin: &PluginRecord,
        entrypoint: &str,
    ) -> Result<(), PluginWorkspaceError> {
        self.ensure_package(
            &plugin.plugin_id,
            &plugin.version,
            entrypoint,
            &plugin.manifest.files,
        )
    }

    /// 核对 `plugin_root/<id>/<version>` 下的界面文件；失败记一条脱敏 warn，返回
    /// `PackageFilesMissing`。
    fn ensure_package(
        &self,
        plugin_id: &str,
        version: &str,
        entrypoint: &str,
        files: &BTreeMap<String, String>,
    ) -> Result<(), PluginWorkspaceError> {
        let package = layout::package_version_dir(&self.plugin_root(), plugin_id, version)
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
        check_package(&package, entrypoint, files).map_err(|problem| {
            tracing::warn!(
                event = "plugin_package_files_missing",
                plugin_id = %plugin_id,
                version = %version,
                path = %problem.path,
                kind = problem.kind,
                "plugin package files are missing or damaged"
            );
            PluginWorkspaceError::PackageFilesMissing
        })
    }
}

pub(super) fn check_package(
    package: &Path,
    entrypoint: &str,
    files: &BTreeMap<String, String>,
) -> Result<(), PackageProblem> {
    let problem = |path: &str, kind: &'static str| PackageProblem {
        path: path.to_string(),
        kind,
    };
    let ui_root = package.join("payload").join("ui");
    let entry = entrypoint.replace('\\', "/");
    let entry = entry.trim_start_matches(UI_PREFIX);
    let expected = files
        .get(&format!("{UI_PREFIX}{entry}"))
        .ok_or_else(|| problem(entry, ENTRY_NOT_LISTED))?;
    if !is_plain_relative(entry) {
        return Err(problem(entry, UNSAFE_PATH));
    }
    read_verified(&ui_root, Path::new(entry), expected, MAX_ASSET_BYTES)
        .map_err(|_| problem(entry, ENTRY_INVALID))?;
    for relative in files.keys().filter_map(|key| key.strip_prefix(UI_PREFIX)) {
        if !is_plain_relative(relative) {
            return Err(problem(relative, UNSAFE_PATH));
        }
        if !ui_root.join(relative).is_file() {
            return Err(problem(relative, FILE_MISSING));
        }
    }
    Ok(())
}

fn is_plain_relative(relative: &str) -> bool {
    !relative.is_empty()
        && Path::new(relative)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

/// 测试夹具：在已安装包目录写一份界面入口文件，并把它的哈希登记进清单。
#[cfg(test)]
pub(crate) fn seed_installed_entry(
    plugin_root: &Path,
    manifest: &mut crate::plugin::manifest::PluginManifest,
    entrypoint: &str,
) {
    use sha2::{Digest, Sha256};

    let package = layout::package_version_dir(plugin_root, &manifest.plugin_id, &manifest.version)
        .expect("package dir");
    let path = package.join(entrypoint);
    std::fs::create_dir_all(path.parent().expect("entry parent")).expect("ui dir");
    let bytes = b"<!doctype html><title>fixture</title>";
    std::fs::write(&path, bytes).expect("entry");
    manifest.files.insert(
        entrypoint.to_string(),
        format!("{:x}", Sha256::digest(bytes)),
    );
}

#[cfg(test)]
#[path = "package_check_tests.rs"]
mod tests;
