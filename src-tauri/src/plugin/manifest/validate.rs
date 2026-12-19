use semver::Version;
use std::path::Path;

use super::{
    generated_protocol, invalid_ui_asset_location, layout, safe_payload_path, safe_relative,
    valid_sha256, valid_workspace_id, ManifestError, PluginManifest,
};

impl PluginManifest {
    pub fn parse(bytes: &[u8]) -> Result<Self, ManifestError> {
        let manifest: Self = serde_json::from_slice(bytes)?;
        manifest.validate()?;
        Ok(manifest)
    }

    pub fn validate(&self) -> Result<(), ManifestError> {
        if !matches!(self.schema_version, 1..=3) {
            return Err(ManifestError::InvalidField("schema_version"));
        }
        layout::validate_plugin_id(&self.plugin_id)
            .map_err(|_| ManifestError::InvalidField("plugin_id"))?;
        // 保留给工作室预览（会话与确认审计），正式安装与打包都不能占用。
        if layout::is_reserved_plugin_id(&self.plugin_id) {
            return Err(ManifestError::InvalidField("plugin_id"));
        }
        Version::parse(&self.version).map_err(|_| ManifestError::InvalidField("version"))?;
        Version::parse(&self.minimum_app_version)
            .map_err(|_| ManifestError::InvalidField("minimum_app_version"))?;
        if self.schema_version <= 2
            && self.protocol_version.as_deref() != Some(generated_protocol::PROTOCOL_VERSION)
        {
            return Err(ManifestError::InvalidField("protocol_version"));
        }
        // v1 是无 UI 的知识 Provider，`ui` 没有可作用的对象。
        if self.schema_version == 1 && self.ui.is_some() {
            return Err(ManifestError::InvalidField("ui"));
        }
        if self.schema_version == 3 {
            if self.protocol_version.is_some() {
                return Err(ManifestError::InvalidField("protocol_version"));
            }
            self.validate_v3()?;
            if !self.supports_current_platform() {
                return Err(ManifestError::UnsupportedPlatform);
            }
            return Ok(());
        }
        if self.contributions.is_some()
            || !self.workers.is_empty()
            || !self.triggers.is_empty()
            || !self.event_channels.is_empty()
            || !self.credentials.is_empty()
            || !self.requested_permissions.is_empty()
            || !self.required_services.is_empty()
            || self.ai_runtime.is_some()
        {
            return Err(ManifestError::InvalidField("schema_version"));
        }
        let has_knowledge = self.has_capability("knowledge_provider");
        let has_workspace = self.has_capability("ui.workspace");
        let allowed = |value: &str| match self.schema_version {
            1 => matches!(
                value,
                "knowledge_provider" | "fs.read_source" | "net.request"
            ),
            _ => matches!(
                value,
                "knowledge_provider"
                    | "fs.read_source"
                    | "net.request"
                    | "ui.workspace"
                    | "agent.request"
                    | "agent.events"
                    | "agent.context"
                    | "storage.kv"
            ),
        };
        if (!has_knowledge && !has_workspace)
            || self.capabilities.iter().any(|value| !allowed(value))
        {
            return Err(ManifestError::InvalidField("capabilities"));
        }
        if self.capabilities.iter().any(|value| value == "net.request")
            || !self.network_domains.is_empty()
        {
            return Err(ManifestError::InvalidField("network_domains"));
        }
        if has_knowledge {
            let limits = self
                .resource_limits
                .as_ref()
                .ok_or(ManifestError::InvalidField("resource_limits"))?;
            if !(64..=1024).contains(&limits.memory_mb) || !(1..=100).contains(&limits.cpu_percent)
            {
                return Err(ManifestError::InvalidField("resource_limits"));
            }
            let entrypoint = self
                .entrypoint
                .as_deref()
                .ok_or(ManifestError::InvalidField("entrypoint"))?;
            if !safe_payload_path(entrypoint) {
                return Err(ManifestError::InvalidField("entrypoint"));
            }
        } else if self.entrypoint.is_some() || self.resource_limits.is_some() {
            return Err(ManifestError::InvalidField("entrypoint"));
        }
        if self.schema_version == 1 && (!self.workspaces.is_empty() || has_workspace) {
            return Err(ManifestError::InvalidField("workspaces"));
        }
        if has_workspace {
            if self.workspaces.is_empty() || self.workspaces.len() > 16 {
                return Err(ManifestError::InvalidField("workspaces"));
            }
            let mut ids = std::collections::HashSet::new();
            for workspace in &self.workspaces {
                if !valid_workspace_id(&workspace.id)
                    || workspace.title.trim().is_empty()
                    || workspace.title.len() > 80
                    || workspace.bridge_version
                        != super::super::generated_workspace_protocol::PROTOCOL_VERSION
                    || !super::safe_workspace_entrypoint(&workspace.entrypoint)
                    || !self
                        .files
                        .contains_key(&workspace.entrypoint.replace('\\', "/"))
                    || workspace.allowed_placements.is_empty()
                    || !workspace
                        .allowed_placements
                        .contains(&workspace.default_placement)
                    || workspace.worker.is_some()
                    // 拖放摆渡依赖 v3 的 `storage.blob` 通道，v2 没有对应能力。
                    || workspace.drops.is_some()
                    || !ids.insert(workspace.id.as_str())
                {
                    return Err(ManifestError::InvalidField("workspaces"));
                }
            }
        } else if !self.workspaces.is_empty() {
            return Err(ManifestError::InvalidField("workspaces"));
        }
        let has_agent_context = self.has_capability("agent.context");
        match &self.agent_integration {
            Some(integration)
                if has_agent_context
                    && integration.skill_entrypoint == "payload/agent/SKILL.md"
                    && self.files.contains_key(&integration.skill_entrypoint) => {}
            None if !has_agent_context => {}
            _ => return Err(ManifestError::InvalidField("agent_integration")),
        }
        if self.files.is_empty()
            || self.files.iter().any(|(path, hash)| {
                !safe_relative(Path::new(path))
                    || !valid_sha256(hash)
                    || (self.schema_version == 2 && invalid_ui_asset_location(path))
            })
        {
            return Err(ManifestError::InvalidField("files"));
        }
        if !self.supports_current_platform() {
            return Err(ManifestError::UnsupportedPlatform);
        }
        Ok(())
    }

    pub fn has_capability(&self, capability: &str) -> bool {
        if self.capabilities.iter().any(|value| value == capability) {
            return true;
        }
        if self.schema_version != 3 {
            return false;
        }
        match capability {
            "ui.workspace" => self
                .contributions
                .as_ref()
                .is_some_and(|value| !value.workspaces.is_empty()),
            "knowledge_provider" => self
                .contributions
                .as_ref()
                .is_some_and(|value| !value.knowledge_providers.is_empty()),
            value => self
                .requested_permissions
                .iter()
                .any(|permission| permission.permission == value),
        }
    }

    pub fn effective_workspaces(&self) -> &[super::PluginWorkspaceManifest] {
        self.contributions
            .as_ref()
            .map_or(self.workspaces.as_slice(), |value| {
                value.workspaces.as_slice()
            })
    }

    pub fn effective_permissions(&self) -> Vec<String> {
        if self.schema_version <= 2 {
            return self.capabilities.clone();
        }
        let mut permissions = self
            .requested_permissions
            .iter()
            .map(|item| item.permission.clone())
            .collect::<Vec<_>>();
        if !self.effective_workspaces().is_empty() {
            permissions.push("ui.workspace".to_owned());
        }
        permissions.sort();
        permissions.dedup();
        permissions
    }

    pub fn ensure_app_compatible(&self, current: &str) -> Result<(), ManifestError> {
        let current =
            Version::parse(current).map_err(|_| ManifestError::InvalidField("app version"))?;
        let required = Version::parse(&self.minimum_app_version)
            .map_err(|_| ManifestError::InvalidField("minimum_app_version"))?;
        if current < required {
            Err(ManifestError::AppVersionUnsupported(
                self.minimum_app_version.clone(),
            ))
        } else {
            Ok(())
        }
    }

    pub(super) fn supports_current_platform(&self) -> bool {
        let Some(target) = current_platform() else {
            return false;
        };
        self.platforms.iter().any(|platform| platform == target)
    }
}

/// 这次构建对应的插件平台标识（清单 `platforms` 里写的那个字符串）；不在支持范围内的目标没有标识。
pub(crate) fn current_platform() -> Option<&'static str> {
    if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some("windows-x86_64")
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("macos-aarch64")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("macos-x86_64")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("linux-x86_64")
    } else {
        None
    }
}
