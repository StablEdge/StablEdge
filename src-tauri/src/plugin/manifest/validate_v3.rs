use semver::VersionReq;
use std::collections::HashSet;
use std::path::Path;

use super::*;

impl PluginManifest {
    pub(super) fn validate_v3(&self) -> Result<(), ManifestError> {
        if !self.capabilities.is_empty()
            || !self.network_domains.is_empty()
            || self.entrypoint.is_some()
            || self.resource_limits.is_some()
            || !self.workspaces.is_empty()
            || self.agent_integration.is_some()
        {
            return Err(ManifestError::InvalidField("schema_version"));
        }
        let contributions = self
            .contributions
            .as_ref()
            .ok_or(ManifestError::InvalidField("contributions"))?;
        if contributions.knowledge_providers.is_empty()
            && contributions.workspaces.is_empty()
            && contributions.skills.is_empty()
            && contributions.resources.is_empty()
            && contributions.topbar_items.is_empty()
            && !contributions.has_surface_locations()
            && !contributions.has_starter_cards()
            && !contributions.has_chat_chips()
        {
            return Err(ManifestError::InvalidField("contributions"));
        }
        if contributions.skills.len() > 1 {
            return Err(ManifestError::InvalidField("contributions"));
        }
        // 纯数据插件（静态顶部栏项 / 不带背景图的示例卡 / 不引用包内资源的对话包裹、
        // 没有 Worker）可以没有任何文件。
        let static_data_only = contributions.knowledge_providers.is_empty()
            && contributions.workspaces.is_empty()
            && contributions.skills.is_empty()
            && contributions.resources.is_empty()
            && !contributions.has_surface_locations()
            && (!contributions.topbar_items.is_empty()
                || !contributions.starter_cards.is_empty()
                || contributions.has_chat_chips())
            && contributions.topbar_items.iter().all(|item| {
                item.entrypoint.is_none() && item.worker.is_none() && item.method.is_none()
            })
            && contributions.starter_provider.is_none()
            && !contributions
                .starter_cards
                .iter()
                .any(PluginStarterCardContribution::has_background_image)
            && !contributions
                .chat_chips
                .iter()
                .any(PluginChatChipContribution::has_package_resources)
            && self.workers.is_empty();
        if (!static_data_only && self.files.is_empty())
            || self.files.iter().any(|(path, hash)| {
                !safe_relative(Path::new(path))
                    || !valid_sha256(hash)
                    || invalid_v3_asset_location(path)
            })
        {
            return Err(ManifestError::InvalidField("files"));
        }

        let mut worker_ids = HashSet::new();
        for worker in &self.workers {
            if !valid_local_id(&worker.id)
                || !worker_ids.insert(worker.id.as_str())
                || worker.protocol_version != "2.0"
                || !safe_worker_entrypoint(&worker.entrypoint)
                || !self
                    .files
                    .contains_key(&worker.entrypoint.replace('\\', "/"))
                || !(64..=2048).contains(&worker.resource_limits.memory_mb)
                || !(1..=100).contains(&worker.resource_limits.cpu_percent)
                || !(1..=64).contains(&worker.resource_limits.max_inflight)
            {
                return Err(ManifestError::InvalidField("workers"));
            }
        }
        if self.triggers.len() > 32 {
            return Err(ManifestError::InvalidField("triggers"));
        }
        let mut trigger_ids = HashSet::new();
        for trigger in &self.triggers {
            let interval_valid = match trigger.kind {
                PluginTriggerKind::Interval => trigger
                    .minimum_interval_seconds
                    .is_some_and(|seconds| (60..=7 * 24 * 60 * 60).contains(&seconds)),
                PluginTriggerKind::Startup | PluginTriggerKind::Resume => {
                    trigger.minimum_interval_seconds.is_none()
                }
            };
            if !valid_local_id(&trigger.id)
                || !trigger_ids.insert(trigger.id.as_str())
                || !worker_ids.contains(trigger.worker.as_str())
                || trigger.operation.is_empty()
                || trigger.operation.len() > 128
                || !trigger.operation.chars().all(|character| {
                    character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
                })
                || !interval_valid
            {
                return Err(ManifestError::InvalidField("triggers"));
            }
        }
        self.validate_v3_channels(&worker_ids)?;
        self.validate_v3_host_only()?;

        let mut contribution_ids = HashSet::new();
        for provider in &contributions.knowledge_providers {
            if !valid_local_id(&provider.id)
                || !contribution_ids.insert(provider.id.as_str())
                || !worker_ids.contains(provider.worker.as_str())
            {
                return Err(ManifestError::InvalidField("contributions"));
            }
        }
        validate_workspaces(&contributions.workspaces, &self.files, &worker_ids)?;
        for workspace in &contributions.workspaces {
            if !contribution_ids.insert(workspace.id.as_str()) {
                return Err(ManifestError::InvalidField("contributions"));
            }
            // 拖放的落点就是插件 blob 存储：没有 `storage.blob` 的插件声明
            // `drops` 是死配置，解析期即拒绝，而不是等用户拖了才失败。
            if workspace.drops.is_some() && !self.has_capability("storage.blob") {
                return Err(ManifestError::InvalidField("contributions"));
            }
            if workspace
                .capture_providers
                .as_ref()
                .is_some_and(|providers| !providers.is_empty())
                && (!self.has_capability("agent.capture") || !self.has_capability("storage.blob"))
            {
                return Err(ManifestError::InvalidField("contributions"));
            }
        }
        // 用户对话框导入最终落点仍是 blob；只申请 files.dialog 没有存储通道。
        if self.has_capability("files.dialog") && !self.has_capability("storage.blob") {
            return Err(ManifestError::InvalidField("requested_permissions"));
        }
        for skill in &contributions.skills {
            if !valid_local_id(&skill.id)
                || !contribution_ids.insert(skill.id.as_str())
                || !safe_skill_entrypoint(&skill.entrypoint)
                || !self
                    .files
                    .contains_key(&skill.entrypoint.replace('\\', "/"))
            {
                return Err(ManifestError::InvalidField("contributions"));
            }
        }
        for resource in &contributions.resources {
            if !valid_local_id(&resource.id)
                || !contribution_ids.insert(resource.id.as_str())
                || !safe_resource_path(&resource.path)
                || resource.media_type.len() < 3
                || resource.media_type.len() > 127
                || !resource.media_type.contains('/')
                || !self.files.contains_key(&resource.path.replace('\\', "/"))
            {
                return Err(ManifestError::InvalidField("contributions"));
            }
        }
        if contributions.topbar_items.len() > limits::MAX_TOPBAR_ITEMS {
            return Err(ManifestError::InvalidField("contributions"));
        }
        let workspace_ids: HashSet<&str> = contributions
            .workspaces
            .iter()
            .map(|workspace| workspace.id.as_str())
            .collect();
        for item in &contributions.topbar_items {
            let has_snapshot_provider = item.worker.is_some() && item.method.is_some();
            let has_surface = item.entrypoint.is_some() && item.bridge_version.is_some();
            if !valid_local_id(&item.id)
                || !contribution_ids.insert(item.id.as_str())
                || item.label.trim().is_empty()
                || item.label.chars().count() > 32
                || item
                    .tooltip
                    .as_ref()
                    .is_some_and(|value| value.trim().is_empty() || value.chars().count() > 160)
                || !(-100..=100).contains(&item.priority)
                || !(limits::MIN_TOPBAR_WIDTH..=limits::MAX_TOPBAR_WIDTH).contains(&item.min_width)
                || !(item.min_width..=limits::MAX_TOPBAR_WIDTH).contains(&item.max_width)
                || !(limits::MIN_TOPBAR_REFRESH_SECONDS..=limits::MAX_TOPBAR_REFRESH_SECONDS)
                    .contains(&item.refresh_seconds)
                || item
                    .workspace
                    .as_deref()
                    .is_some_and(|id| !workspace_ids.contains(id))
                || item
                    .worker
                    .as_deref()
                    .is_some_and(|id| !worker_ids.contains(id))
                || item
                    .method
                    .as_deref()
                    .is_some_and(|method| !valid_topbar_method(method))
                || item.entrypoint.is_some() != item.bridge_version.is_some()
                || item.entrypoint.as_deref().is_some_and(|entrypoint| {
                    !safe_workspace_entrypoint(entrypoint)
                        || !self.files.contains_key(&entrypoint.replace('\\', "/"))
                })
                || item
                    .bridge_version
                    .as_deref()
                    .is_some_and(|version| version != "1.0")
                || (item.method.is_some() && (!has_snapshot_provider || has_surface))
                || (item.worker.is_some() && item.method.is_none() && !has_surface)
                || (!has_snapshot_provider
                    && !has_surface
                    && item.refresh_seconds != default_topbar_refresh_seconds())
            {
                return Err(ManifestError::InvalidField("contributions"));
            }
        }
        self.validate_v3_chat_chips(contributions)?;
        self.validate_v3_starter(contributions, &worker_ids)?;

        // 权限名单及 `storage.blob` 只收在 v3 的原因见 `permission_allowlist`。
        let mut permissions = HashSet::new();
        for request in &self.requested_permissions {
            let host_permission = request.worker == super::super::host_permissions::HOST_WORKER_ID
                && super::super::host_permissions::can_target_host(&request.permission);
            if !super::permission_allowlist::allowed_permission(&request.permission)
                || (!host_permission && !worker_ids.contains(request.worker.as_str()))
                || !permissions.insert((request.worker.as_str(), request.permission.as_str()))
            {
                return Err(ManifestError::InvalidField("requested_permissions"));
            }
            permission_scope::validate_permission_scope(request)?;
        }
        permission_scope::validate_net_local_pairing(&self.requested_permissions)?;
        // Skill-only 插件不需要 Workspace 或 agent.context。只有同时提供 Workspace
        // 时，Skill 与 context 权限才必须一起出现，避免可绑定 UI 形成半成品。
        let has_workspace = !contributions.workspaces.is_empty();
        let has_skill = !contributions.skills.is_empty();
        let agent_context = self
            .requested_permissions
            .iter()
            .find(|request| request.permission == "agent.context");
        if has_workspace && has_skill != agent_context.is_some() {
            return Err(ManifestError::InvalidField("contributions"));
        }
        permission_scope::validate_surface_connects(contributions, &self.requested_permissions)?;
        self.validate_v3_surfaces(contributions)?;
        // 声明与权限必须成对出现：只声明不申请，宿主永远不会去执行它，是死配置；
        // 只申请不声明，宿主拿不到"装什么"的答案，只能在运行时报错。两种都是清单
        // 写错了，装的时候就该拦下来。
        let wants_runtime = permissions
            .iter()
            .any(|(_, permission)| *permission == "runtime.ai");
        match (&self.ai_runtime, wants_runtime) {
            (Some(declaration), true) => {
                declaration.validate()?;
                // companion 脚本必须是包内已登记、已计入哈希的资源，否则"随插件一起
                // 签名"这句话就不成立。
                if !contributions
                    .resources
                    .iter()
                    .any(|resource| resource.id == declaration.companion.resource_id)
                {
                    return Err(ManifestError::InvalidField("ai_runtime"));
                }
            }
            (None, false) => {}
            _ => return Err(ManifestError::InvalidField("ai_runtime")),
        }
        if self
            .publisher_key_id
            .as_deref()
            .is_some_and(|value| !valid_publisher_key_id(value))
            || self.publisher_key_id.is_some() != self.signature.is_some()
        {
            return Err(ManifestError::InvalidField("publisher_key_id"));
        }

        let mut services = HashSet::new();
        for service in &self.required_services {
            if !valid_service_id(&service.service_id)
                || VersionReq::parse(&service.version).is_err()
                || !worker_ids.contains(service.worker.as_str())
                || !permissions.contains(&(service.worker.as_str(), "service.invoke"))
                || !services.insert((service.worker.as_str(), service.service_id.as_str()))
            {
                return Err(ManifestError::InvalidField("required_services"));
            }
        }
        super::super::i18n_validate::validate_display_metadata(self)?;
        Ok(())
    }
}
