use super::surface_capability::TOPBAR_SURFACE_KIND;
use super::{
    ContextReadRate, PluginTopbarSurfaceOpenRequest, PluginTopbarSurfaceSession,
    PluginWorkspaceError, PluginWorkspaceService, SessionRecord, SESSION_TTL_SECS,
};
use crate::plugin::registry::PluginRecord;

/// 入口路径里去掉的界面目录前缀；iframe 地址只带它后面的部分。
const UI_ENTRY_PREFIX: &str = "payload/ui/";

/// [`PluginWorkspaceService::issue_session`] 的入参：要签发的界面是谁、从哪个入口打开。
pub(super) struct SessionSpec<'a> {
    pub plugin: &'a PluginRecord,
    /// 写进 `SessionRecord.workspace_id`：标题栏是挂件 id，浮层是 workspace id。
    pub surface_id: &'a str,
    pub entrypoint: &'a str,
    pub bridge_version: &'a str,
    pub default_worker_id: Option<&'a str>,
    pub surface_kind: &'static str,
}

/// 签发结果；`url` 含 token，只回给宿主自己的界面。
pub(super) struct IssuedSession {
    pub instance_id: String,
    pub nonce: String,
    pub url: String,
    pub expires_at: i64,
}

impl PluginWorkspaceService {
    pub fn validate_topbar_session(
        &self,
        instance_id: &str,
        plugin_id: &str,
        item_id: &str,
        worker_id: &str,
    ) -> Result<(), PluginWorkspaceError> {
        self.prune_expired();
        let sessions = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?;
        let valid = sessions.values().any(|record| {
            record.instance_id == instance_id
                && record.plugin_id == plugin_id
                && record.workspace_id == item_id
                && record.surface_kind == TOPBAR_SURFACE_KIND
                && record.default_worker_id.as_deref() == Some(worker_id)
                && record.expires_at >= chrono::Utc::now().timestamp()
        });
        valid
            .then_some(())
            .ok_or(PluginWorkspaceError::PermissionDenied)
    }

    pub fn open_topbar_surface(
        &self,
        request: PluginTopbarSurfaceOpenRequest,
        plugin_ui_port: u16,
    ) -> Result<PluginTopbarSurfaceSession, PluginWorkspaceError> {
        let plugin = self
            .registry
            .get(&request.plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .filter(|plugin| plugin.status == "enabled")
            .ok_or(PluginWorkspaceError::Disabled)?;
        let item = plugin
            .manifest
            .contributions
            .as_ref()
            .and_then(|contributions| {
                contributions
                    .topbar_items
                    .iter()
                    .find(|item| item.id == request.item_id && item.entrypoint.is_some())
                    .cloned()
            })
            .ok_or(PluginWorkspaceError::NotFound)?;
        let entrypoint = item
            .entrypoint
            .clone()
            .ok_or(PluginWorkspaceError::NotFound)?;
        let bridge_version = item
            .bridge_version
            .clone()
            .ok_or(PluginWorkspaceError::NotFound)?;
        self.ensure_package_files(&plugin, &entrypoint)?;
        let issued = self.issue_session(
            SessionSpec {
                plugin: &plugin,
                surface_id: &item.id,
                entrypoint: &entrypoint,
                bridge_version: &bridge_version,
                default_worker_id: item.worker.as_deref(),
                surface_kind: TOPBAR_SURFACE_KIND,
            },
            plugin_ui_port,
        )?;
        Ok(PluginTopbarSurfaceSession {
            plugin_id: plugin.plugin_id,
            item_id: item.id,
            instance_id: issued.instance_id,
            nonce: issued.nonce,
            url: issued.url,
            expires_at: issued.expires_at,
        })
    }

    /// 签发一个界面会话的后半段：生成 token / instance / nonce、定过期时间、写入
    /// [`SessionRecord`]，拼出 iframe 地址。标题栏挂件与示例卡「查看」浮层共用；调用方已核对
    /// 插件启用、界面声明与包文件。
    pub(super) fn issue_session(
        &self,
        spec: SessionSpec<'_>,
        plugin_ui_port: u16,
    ) -> Result<IssuedSession, PluginWorkspaceError> {
        let token = uuid::Uuid::new_v4().simple().to_string();
        let instance_id = uuid::Uuid::new_v4().to_string();
        let nonce = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let now = chrono::Utc::now().timestamp();
        let expires_at = now + SESSION_TTL_SECS;
        self.prune_expired();
        self.sessions
            .write()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .insert(
                token.clone(),
                SessionRecord {
                    scope_user_hash: self.scope_user_hash(),
                    plugin_id: spec.plugin.plugin_id.clone(),
                    version: spec.plugin.version.clone(),
                    workspace_id: spec.surface_id.to_owned(),
                    entrypoint: spec.entrypoint.to_owned(),
                    bridge_version: spec.bridge_version.to_owned(),
                    default_worker_id: spec.default_worker_id.map(str::to_owned),
                    surface_kind: spec.surface_kind.to_owned(),
                    host_theme: spec.plugin.manifest.uses_host_theme(),
                    instance_id: instance_id.clone(),
                    token: token.clone(),
                    nonce: nonce.clone(),
                    expires_at,
                    context: None,
                    context_rate_window_started_at: now,
                    context_rate_count: 0,
                    context_read_rate: ContextReadRate::new(now),
                    preview_source: None,
                },
            );
        let entry = spec.entrypoint.trim_start_matches(UI_ENTRY_PREFIX);
        Ok(IssuedSession {
            instance_id,
            nonce,
            url: format!(
                "http://127.0.0.1:{plugin_ui_port}{}/{token}/{entry}",
                crate::security::server::PLUGIN_UI_ASSET_PREFIX
            ),
            expires_at,
        })
    }
}
