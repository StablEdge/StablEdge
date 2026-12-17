//! 示例卡「查看」浮层的会话签发（契约 starter-card-view §2 open 第 1～6 步）。照
//! [`PluginWorkspaceService::open_topbar_surface`] 写：找卡与核对在 `starter::view_target`，
//! 这里核对 workspace 与包文件后用 `issue_session` 签发，`surface_kind` 为
//! [`STARTER_VIEW_SURFACE_KIND`]。浮层能调的方法由 `surface_capability` 按白名单放行；关浮层走
//! 现有的 [`PluginWorkspaceService::close`]。

use super::surface_capability::STARTER_VIEW_SURFACE_KIND;
use super::topbar_surface::SessionSpec;
use super::PluginWorkspaceService;
use crate::plugin::manifest::PluginWorkspaceManifest;
use crate::plugin::registry::PluginRecord;
use crate::plugin::starter::resolve::pick_i18n_language;
use crate::plugin::starter::view::{
    PluginStarterViewContext, PluginStarterViewOpenRequest, PluginStarterViewSession,
};
use crate::plugin::starter::view_target::{
    dynamic_snapshot, find_starter_view, StarterViewOpenError,
};

/// 浮层标题：i18n `workspaces.<id>.title` → 清单原文。
fn workspace_title(
    plugin: &PluginRecord,
    workspace: &PluginWorkspaceManifest,
    locale: &str,
) -> String {
    pick_i18n_language(&plugin.manifest, locale)
        .and_then(|language| language.workspaces.get(&workspace.id))
        .map(|entry| entry.title.trim())
        .filter(|title| !title.is_empty())
        .unwrap_or(workspace.title.as_str())
        .to_owned()
}

impl PluginWorkspaceService {
    /// 打开一张示例卡的「查看」浮层。`user_scope` 是动态卡缓存的账号键（同列表命令），
    /// `locale` 是当前界面语言，原样放进 `initial_context.locale`。
    pub fn open_starter_view_surface(
        &self,
        request: &PluginStarterViewOpenRequest,
        user_scope: &str,
        locale: &str,
        plugin_ui_port: u16,
    ) -> Result<PluginStarterViewSession, StarterViewOpenError> {
        let plugin = self
            .registry
            .get(&request.plugin_id)
            .map_err(|_| StarterViewOpenError::OpenFailed)?;
        let now_ms = chrono::Utc::now().timestamp_millis();
        let dynamic = plugin
            .as_ref()
            .map(|record| dynamic_snapshot(user_scope, record, now_ms))
            .unwrap_or_default();
        let view = find_starter_view(
            plugin.as_ref(),
            &dynamic,
            &request.card_id,
            request.source,
            locale,
        )?;
        let plugin = plugin.ok_or(StarterViewOpenError::PluginDisabled)?;
        let workspace = plugin
            .manifest
            .effective_workspaces()
            .iter()
            .find(|workspace| workspace.id == view.workspace)
            .ok_or(StarterViewOpenError::NotDeclared)?;
        let issued = self
            .ensure_package_files(&plugin, &workspace.entrypoint)
            .and_then(|()| {
                self.issue_session(
                    SessionSpec {
                        plugin: &plugin,
                        surface_id: &workspace.id,
                        entrypoint: &workspace.entrypoint,
                        bridge_version: &workspace.bridge_version,
                        default_worker_id: workspace.worker.as_deref(),
                        surface_kind: STARTER_VIEW_SURFACE_KIND,
                    },
                    plugin_ui_port,
                )
            })
            .map_err(|error| {
                tracing::warn!(
                    event = "plugin_starter_view_open_failed",
                    plugin_id = %plugin.plugin_id,
                    card_id = %request.card_id,
                    %error,
                    "starter view session could not be opened"
                );
                StarterViewOpenError::OpenFailed
            })?;
        tracing::info!(
            event = "plugin_starter_view_opened",
            plugin_id = %plugin.plugin_id,
            workspace_id = %workspace.id,
            card_id = %request.card_id,
            instance_id = %issued.instance_id,
            "plugin starter view lifecycle"
        );
        Ok(PluginStarterViewSession {
            plugin_id: plugin.plugin_id.clone(),
            workspace_id: workspace.id.clone(),
            instance_id: issued.instance_id,
            url: issued.url,
            nonce: issued.nonce,
            bridge_version: workspace.bridge_version.clone(),
            title: workspace_title(&plugin, workspace, locale),
            expires_at: issued.expires_at,
            initial_context: PluginStarterViewContext {
                card_id: request.card_id.clone(),
                source: request.source,
                reference: view.reference,
                locale: locale.to_owned(),
            },
        })
    }
}

#[cfg(test)]
#[path = "starter_view_surface_tests.rs"]
mod tests;
