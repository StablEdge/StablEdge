//! Studio 的只读构建校验。
//!
//! 这里曾经还有 `list` / `read` / `write` 三个文件 API，用来喂面板里的文件树和
//! textarea。插件源码目录的创建与修改现在归 Agent（内置 `plugin-creator` skill +
//! `plugin_pack` 工具，源码可落在任意普通目录），宿主不再维护第二套窄文件 API。

use ed25519_dalek::SigningKey;
use serde::Serialize;
use specta::Type;

use crate::plugin::manifest::PluginManifest;
use crate::plugin::pack::PluginPackService;
use crate::plugin_worker::policy::runs_on_this_computer;

use super::service::{PluginStudioService, STUDIO_MANIFEST_INVALID};

#[derive(Debug, Clone, Serialize, Type)]
pub struct StudioValidationIssue {
    pub code: String,
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct StudioValidationReport {
    pub valid: bool,
    pub plugin_id: Option<String>,
    pub version: Option<String>,
    pub issues: Vec<StudioValidationIssue>,
    /// 打包出的 manifest 里推导为「本电脑模式」的 Worker id（见 `runs_on_this_computer`），
    /// 前端据此弹预览前的勾选框；校验失败时为空。可选只为不破坏前端旧的类型用法。
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub local_mode_workers: Option<Vec<String>>,
}

pub async fn validate(
    service: &PluginStudioService,
    signing_key: &SigningKey,
) -> StudioValidationReport {
    let root = match service.project_root().await {
        Ok(root) => root,
        Err(message) => return invalid_report("STUDIO_GRANT_REQUIRED", "", message),
    };
    match PluginPackService.build(&root, signing_key) {
        Ok(artifact) => StudioValidationReport {
            valid: true,
            local_mode_workers: Some(local_mode_workers(&artifact.manifest)),
            plugin_id: Some(artifact.manifest.plugin_id),
            version: Some(artifact.manifest.version),
            issues: Vec::new(),
        },
        Err(error) => invalid_report(
            error.protocol_code(),
            "plugin.json",
            format!("{STUDIO_MANIFEST_INVALID}: {error}"),
        ),
    }
}

fn invalid_report(code: &str, path: &str, message: String) -> StudioValidationReport {
    StudioValidationReport {
        valid: false,
        plugin_id: None,
        version: None,
        issues: vec![StudioValidationIssue {
            code: code.to_string(),
            path: path.to_string(),
            message,
        }],
        local_mode_workers: Some(Vec::new()),
    }
}

/// 按 manifest 里的声明顺序列出本电脑模式的 Worker id。
fn local_mode_workers(manifest: &PluginManifest) -> Vec<String> {
    manifest
        .workers
        .iter()
        .filter(|worker| runs_on_this_computer(worker))
        .map(|worker| worker.id.clone())
        .collect()
}
