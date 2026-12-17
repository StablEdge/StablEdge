//! `ui.open_external` 的 http 许可。只有未签名、且在 `host` 一侧给 `ui.open_external` 声明了
//! `allow_insecure_http: true` 的包能打开 http 链接（https 不经这里）。
//!
//! 正式会话按注册表里的信任级别与 manifest 判。工作室预览会话以保留 id 签发，注册表里查不到它，
//! 改读登记里预览包自己的 manifest；预览包不签名，一律按未签名判，和正式的未签名包是同一条规则。

use super::{PluginWorkspaceError, PluginWorkspaceService, SessionRecord};
use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::trust::TRUST_USER_APPROVED_UNSIGNED;

pub(super) const PERMISSION_UI_OPEN_EXTERNAL: &str = "ui.open_external";

impl PluginWorkspaceService {
    /// 该会话能否打开 http 链接。正式会话的插件不在注册表里时报 `NotFound`。
    pub(super) fn allows_insecure_http(
        &self,
        session: &SessionRecord,
    ) -> Result<bool, PluginWorkspaceError> {
        if let Some(preview) = &session.preview_source {
            return Ok(declares_insecure_http(preview.binding.manifest()));
        }
        let plugin = self
            .registry
            .get(&session.plugin_id)
            .map_err(|_| PluginWorkspaceError::Storage)?
            .ok_or(PluginWorkspaceError::NotFound)?;
        let unsigned = plugin.trust_level == TRUST_USER_APPROVED_UNSIGNED;
        Ok(unsigned && declares_insecure_http(&plugin.manifest))
    }
}

/// manifest 在 `host` 一侧给 `ui.open_external` 声明了 `allow_insecure_http: true`。
fn declares_insecure_http(manifest: &PluginManifest) -> bool {
    manifest.requested_permissions.iter().any(|permission| {
        permission.permission == PERMISSION_UI_OPEN_EXTERNAL
            && permission.worker == HOST_WORKER_ID
            && permission
                .scope
                .as_ref()
                .is_some_and(|scope| scope.allow_insecure_http == Some(true))
    })
}
