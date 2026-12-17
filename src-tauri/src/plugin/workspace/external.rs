use super::external_http::PERMISSION_UI_OPEN_EXTERNAL;
use super::external_rate;
use super::{PluginWorkspaceError, PluginWorkspaceOpenExternalRequest, PluginWorkspaceService};

impl PluginWorkspaceService {
    pub fn open_external(
        &self,
        request: &PluginWorkspaceOpenExternalRequest,
    ) -> Result<(), PluginWorkspaceError> {
        if !request.user_activated || request.url.len() > 2048 {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        let session = self.authorized_session(&request.instance_id, PERMISSION_UI_OPEN_EXTERNAL)?;
        let url = validate_external_url(&request.url)?;
        // http 许可见 `external_http.rs`：正式会话看注册表，预览会话看登记里的预览包 manifest。
        if url.scheme() == "http" && !self.allows_insecure_http(&session)? {
            return Err(PluginWorkspaceError::PermissionDenied);
        }
        // 只给全部校验都过了的请求计数：URL 或权限不对的请求不占名额。
        if !external_rate::check_and_record(&request.instance_id) {
            tracing::warn!(
                event = "plugin_workspace_external_rate_limited",
                plugin_id = %session.plugin_id,
                workspace_id = %session.workspace_id,
                "plugin workspace external link rate limited"
            );
            return Err(PluginWorkspaceError::RateLimited);
        }
        crate::security::open_url(&url).map_err(|error| {
            if error.is_launch_failure() {
                PluginWorkspaceError::ExternalOpenFailed
            } else {
                PluginWorkspaceError::UnsafePath
            }
        })?;
        tracing::info!(
            event = "plugin_workspace_external_opened",
            plugin_id = %session.plugin_id,
            workspace_id = %session.workspace_id,
            scheme = url.scheme(),
            "plugin workspace external link audit"
        );
        Ok(())
    }
}

fn validate_external_url(value: &str) -> Result<url::Url, PluginWorkspaceError> {
    let url = url::Url::parse(value).map_err(|_| PluginWorkspaceError::UnsafePath)?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(PluginWorkspaceError::UnsafePath);
    }
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_urls_only_allow_http_s_without_credentials() {
        assert!(validate_external_url("https://example.com/docs?q=1").is_ok());
        assert!(validate_external_url("http://localhost:3000").is_ok());
        for value in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "mailto:a@example.com",
            "https://user:secret@example.com/",
            "/relative",
        ] {
            assert!(validate_external_url(value).is_err(), "{value}");
        }
    }
}
