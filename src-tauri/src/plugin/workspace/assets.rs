use std::path::{Component, Path};

use super::sdk_script;
use super::verified_read::read_verified;
use super::{
    PluginWorkspaceAsset, PluginWorkspaceError, PluginWorkspaceService, SessionRecord,
    MAX_ASSET_BYTES,
};
use crate::plugin::layout;

impl PluginWorkspaceService {
    pub fn asset(
        &self,
        token: &str,
        relative: &str,
    ) -> Result<PluginWorkspaceAsset, PluginWorkspaceError> {
        let record = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .get(token)
            .cloned()
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        if record.expires_at < chrono::Utc::now().timestamp() {
            self.remove_token(token);
            return Err(PluginWorkspaceError::SessionExpired);
        }
        if record.scope_user_hash != self.scope_user_hash() {
            self.remove_token(token);
            return Err(PluginWorkspaceError::SessionExpired);
        }
        // 路由只回 HTTP 状态、body 为空，不记这一条就没处查「插件为什么空白」。
        // 只记插件 id、包内相对路径和错误类型，不记 token 与绝对路径。
        let result = self.read_asset(&record, relative);
        if let Err(error) = &result {
            tracing::warn!(
                event = "plugin_workspace_asset_rejected",
                plugin_id = %record.plugin_id,
                path = %relative,
                error = ?error,
                "plugin workspace asset request failed"
            );
        }
        result
    }

    fn read_asset(
        &self,
        record: &SessionRecord,
        relative: &str,
    ) -> Result<PluginWorkspaceAsset, PluginWorkspaceError> {
        let relative_path = Path::new(relative);
        if relative_path.as_os_str().is_empty()
            || relative_path.is_absolute()
            || relative_path
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err(PluginWorkspaceError::UnsafePath);
        }
        let manifest_path = format!("payload/ui/{}", relative.replace('\\', "/"));
        let (expected_hash, ui_root) = if let Some(preview) = &record.preview_source {
            (
                preview
                    .files
                    .get(&manifest_path)
                    .cloned()
                    .ok_or(PluginWorkspaceError::AssetInvalid)?,
                preview.root.join("payload").join("ui"),
            )
        } else {
            let plugin = self
                .registry
                .get(&record.plugin_id)
                .map_err(|_| PluginWorkspaceError::Storage)?
                .filter(|plugin| plugin.status == "enabled" && plugin.version == record.version)
                .ok_or(PluginWorkspaceError::Disabled)?;
            let expected_hash = plugin
                .manifest
                .files
                .get(&manifest_path)
                .cloned()
                .ok_or(PluginWorkspaceError::AssetInvalid)?;
            let package = layout::package_version_dir(
                &self.plugin_root(),
                &record.plugin_id,
                &record.version,
            )
            .map_err(|_| PluginWorkspaceError::UnsafePath)?;
            (expected_hash, package.join("payload").join("ui"))
        };
        let (canonical_target, bytes) =
            read_verified(&ui_root, relative_path, &expected_hash, MAX_ASSET_BYTES)?;
        let is_html = canonical_target
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case("html"));
        if is_html
            && record
                .entrypoint
                .trim_start_matches("payload/ui/")
                .replace('\\', "/")
                != relative.replace('\\', "/")
        {
            return Err(PluginWorkspaceError::AssetInvalid);
        }
        Ok(PluginWorkspaceAsset {
            content_type: content_type(&canonical_target),
            bytes,
            is_html,
        })
    }

    pub fn bridge_script(&self, token: &str) -> Result<Vec<u8>, PluginWorkspaceError> {
        let record = self
            .sessions
            .read()
            .map_err(|_| PluginWorkspaceError::Storage)?
            .get(token)
            .cloned()
            .filter(|record| record.expires_at >= chrono::Utc::now().timestamp())
            .ok_or(PluginWorkspaceError::SessionExpired)?;
        if record.preview_source.is_none() {
            let _plugin = self
                .registry
                .get(&record.plugin_id)
                .map_err(|_| PluginWorkspaceError::Storage)?
                .filter(|plugin| plugin.status == "enabled" && plugin.version == record.version)
                .ok_or(PluginWorkspaceError::Disabled)?;
        }
        let context = serde_json::json!({
            "protocolVersion": record.bridge_version,
            "pluginId": record.plugin_id,
            "workspaceId": record.workspace_id,
            "surfaceKind": record.surface_kind,
            "instanceId": record.instance_id,
            "nonce": record.nonce,
            "defaultWorkerId": record.default_worker_id,
        });
        let source = sdk_script::render(&context);
        Ok(source.into_bytes())
    }

    fn remove_token(&self, token: &str) {
        if let Ok(mut sessions) = self.sessions.write() {
            sessions.remove(token);
        }
    }
}

fn content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_asset_mime_is_nosniff_compatible() {
        assert_eq!(
            content_type(Path::new("index.html")),
            "text/html; charset=utf-8"
        );
        assert_eq!(
            content_type(Path::new("app.js")),
            "text/javascript; charset=utf-8"
        );
        assert_eq!(
            content_type(Path::new("payload.exe")),
            "application/octet-stream"
        );
    }
}
