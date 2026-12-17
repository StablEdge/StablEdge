#[cfg(test)]
mod account_switch_marker_tests;
#[cfg(test)]
mod account_switch_tests;
mod broker;
#[cfg(feature = "gui")]
pub(crate) mod commands;
mod confirm_audit;
pub mod generated_contract;
#[cfg(test)]
mod local_mode_tests;
mod preview;
mod preview_grants;
mod preview_i18n;
#[cfg(test)]
mod preview_lifecycle_grants_tests;
#[cfg(test)]
mod preview_tests;
mod residue_marker;
mod service;
mod studio_gate;
mod sweep;
#[cfg(test)]
mod sweep_tests;
mod teardown;
#[cfg(test)]
mod teardown_tests;

pub(crate) use preview_i18n::PreviewCatalogSource;
pub(crate) use residue_marker::{pending_preview_residue, PreviewResidueMarker};
pub(crate) use service::PluginStudioService;
pub(crate) use sweep::sweep_residue;

/// 停止、重新预览、关创作模式（`settings_core::user_config::apply_patch`）都先走这里：摘掉预览
/// 界面会话，再停保留 id 名下的 Worker 进程、撤令牌（实现见 `HostWorkerBroker::stop_preview_workers`）。
/// 不放在只有图形版才编的 `commands` 里：纯终端宿主改设置时同样要关。
pub(crate) async fn close_preview_workspace(state: &crate::state::AppState) {
    if let Some(session) = state.plugin_studio.preview_status().await {
        if let Some(workspace) = session.workspace_session {
            state.plugin_workspace.close(&workspace.instance_id);
        }
    }
    state.worker_broker.stop_preview_workers().await;
}

#[cfg(test)]
mod tests {
    use super::preview;
    use super::service::PluginStudioService;
    use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
    use ed25519_dalek::SigningKey;
    use std::fs;
    use tempfile::tempdir;

    #[tokio::test]
    async fn grant_is_session_only() {
        let root = tempdir().expect("root");
        let canonical = std::fs::canonicalize(root.path()).expect("canonical root");
        let service = PluginStudioService::default();
        service.open(canonical.clone()).await;
        assert_eq!(
            service.project_root().await.expect("granted root"),
            canonical
        );

        assert!(service.revoke().await);
        assert!(service.project_root().await.is_err());
    }

    #[tokio::test]
    async fn preview_and_dev_install_are_epoch_scoped_and_only_anchor_the_registry() {
        let project = studio_project();
        let user_root = tempdir().expect("user root");
        let service = PluginStudioService::default();
        service
            .open(std::fs::canonicalize(project.path()).expect("canonical root"))
            .await;
        let key = SigningKey::from_bytes(&[7; 32]);
        let workspace = crate::plugin::workspace::PluginWorkspaceService::new(
            user_root.path().join("plugin"),
            user_root.path().join("plugindata"),
            user_root.path().to_path_buf(),
        );

        let session = preview::start(&service, user_root.path(), &key, &workspace, 4321, &[])
            .await
            .expect("start preview");
        assert!(std::path::Path::new(&session.package_path).is_file());
        assert!(!user_root.path().join("plugin").exists());
        let workspace_session = session
            .workspace_session
            .as_ref()
            .expect("workspace preview");
        assert!(workspace_session.url.starts_with("http://127.0.0.1:4321/"));
        assert_eq!(workspace_session.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
        assert_eq!(session.plugin_id, "com.example.studio-preview");
        workspace
            .validate_workspace_session(
                &workspace_session.instance_id,
                &workspace_session.plugin_id,
                &workspace_session.workspace_id,
            )
            .expect("read-only workspace session");
        assert!(workspace
            .validate_workspace_session(
                &workspace_session.instance_id,
                &session.plugin_id,
                &workspace_session.workspace_id,
            )
            .is_err());
        let registry = crate::plugin::registry::PluginRegistry::new(user_root.path().into());
        let rows = registry.list().expect("registry rows");
        assert!(rows.is_empty(), "预览不能让 list 多出任何插件");
        let anchor = registry
            .get(STUDIO_PREVIEW_PLUGIN_ID)
            .expect("get anchor")
            .expect("anchor row");
        assert_eq!(anchor.status, crate::plugin::registry::STATUS_UNINSTALLED);
        assert!(registry.get(&session.plugin_id).expect("get").is_none());
        let token = workspace_session
            .url
            .split("/secure/plugin-ui/")
            .nth(1)
            .and_then(|value| value.split('/').next())
            .expect("preview token");
        let asset = workspace.asset(token, "index.html").expect("preview asset");
        assert_eq!(asset.bytes, b"<main>Studio Preview</main>");

        let installed = preview::install_dev(&service)
            .await
            .expect("isolated dev install");
        assert!(installed.dev_installed);
        let install_root = installed.dev_install_path.expect("dev install path");
        assert!(std::path::Path::new(&install_root)
            .join("install.json")
            .is_file());
        assert!(!user_root.path().join("plugin").exists());

        let epoch_root = session.epoch_root;
        assert!(service.stop_preview().await.expect("stop preview"));
        assert!(!std::path::Path::new(&epoch_root).exists());
        assert!(workspace.asset(token, "index.html").is_err());
        assert!(project.path().join("plugin.json").is_file());
    }

    /// 创作工程把 plugin_id 写成保留 id 时，打包（预览与发布共用）在校验阶段就拒绝。
    #[test]
    fn packing_rejects_the_reserved_preview_id() {
        let project = studio_project_with(crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID);
        let key = SigningKey::from_bytes(&[7; 32]);
        let result = crate::plugin::pack::PluginPackService.build(project.path(), &key);
        assert!(matches!(
            result,
            Err(crate::plugin::pack::PackError::Manifest(
                crate::plugin::manifest::ManifestError::InvalidField("plugin_id")
            ))
        ));
    }

    pub(super) fn studio_project() -> tempfile::TempDir {
        studio_project_with("com.example.studio-preview")
    }

    pub(super) fn studio_project_with(plugin_id: &str) -> tempfile::TempDir {
        build_studio_project(plugin_id, None)
    }

    /// 声明了必选宿主权限（`host` 的 `net.fetch`）的预览工程。
    pub(super) fn studio_project_with_host_permission() -> tempfile::TempDir {
        let requested = serde_json::json!([{
            "permission": crate::plugin::host_permissions::HOST_PERMISSION_NET_FETCH,
            "worker": crate::plugin::host_permissions::HOST_WORKER_ID
        }]);
        build_studio_project("com.example.studio-preview", Some(requested))
    }

    pub(super) fn build_studio_project(
        plugin_id: &str,
        requested_permissions: Option<serde_json::Value>,
    ) -> tempfile::TempDir {
        let root = tempdir().expect("studio project");
        let payload = root.path().join("payload").join("resources");
        fs::create_dir_all(&payload).expect("payload directory");
        fs::write(payload.join("data.txt"), b"preview payload").expect("payload");
        fs::write(
            payload.join("icon.png"),
            crate::plugin::icon_validate::png_bytes(200),
        )
        .expect("icon");
        let ui = root.path().join("payload").join("ui");
        fs::create_dir_all(&ui).expect("ui directory");
        fs::write(ui.join("index.html"), b"<main>Studio Preview</main>").expect("ui entrypoint");
        let platform = if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            "windows-x86_64"
        } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            "macos-aarch64"
        } else if cfg!(target_os = "linux") {
            "linux-x86_64"
        } else {
            "macos-x86_64"
        };
        let mut manifest = serde_json::json!({
            "schema_version": 3,
            "plugin_id": plugin_id,
            "name": "Studio Preview",
            "version": "1.0.0",
            "minimum_app_version": "0.3.7",
            "icon": { "resource_id": "icon" },
            "contributions": {
                "workspaces": [{
                    "id": "main",
                    "title": "Studio Preview",
                    "entrypoint": "payload/ui/index.html",
                    "bridge_version": "1.0",
                    "allowed_placements": ["replace_editor"],
                    "default_placement": "replace_editor"
                }],
                "resources": [{
                    "id": "data",
                    "path": "payload/resources/data.txt",
                    "media_type": "text/plain"
                }, {
                    "id": "icon",
                    "path": "payload/resources/icon.png",
                    "media_type": "image/png"
                }]
            },
            "platforms": [platform],
            "files": {},
            "publisher": "test",
            "signature": ""
        });
        if let Some(requested) = requested_permissions {
            manifest["requested_permissions"] = requested;
        }
        fs::write(
            root.path().join("plugin.json"),
            serde_json::to_vec_pretty(&manifest).expect("manifest json"),
        )
        .expect("manifest");
        root
    }
}
