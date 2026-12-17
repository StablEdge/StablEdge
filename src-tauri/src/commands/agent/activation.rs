//! 插件 Activation 绑定的签发：桌面会话与远程会话共用同一套判定。
//!
//! 无界面插件（有 Worker 与 Skill、没有工作区）不再默认接入每一轮：桌面端由用户在
//! 「对话插件」里点亮，远程端由 `!plugin use` 点名；设为常驻的插件两边都每轮签发。
//! 常驻名单存在宿主的用户配置里，远程轮次没有前端可问。
//!
//! 签发只决定「这一轮能看到哪些插件」，Worker 实际以什么策略执行仍由授权表裁决。
use std::collections::HashSet;

use super::request::{PluginBindingKind, PluginBindingRequest, SendMessageRequest};
use crate::commands::error::{CommandResult, SerializableError};
use crate::plugin::manifest::PluginManifest;
use crate::plugin::registry::PluginRecord;
use crate::state::AppState;

/// 本轮要签发哪些插件。
#[derive(Clone, Copy)]
pub(crate) enum Selection<'a> {
    /// 调用方没有点名（任务编排等不经插件菜单的入口）：所有可接入的插件。
    All,
    /// 桌面会话：有工作区的插件照旧签发，无界面插件只签发点名的。
    Desktop(&'a [String]),
    /// 远程会话：只签发点名的。对面打不开工作区，不能因为插件有界面就默认接入。
    Only(&'a [String]),
}

impl Selection<'_> {
    fn admits(self, manifest: &PluginManifest, plugin_id: &str) -> bool {
        let named = |ids: &[String]| ids.iter().any(|id| id == plugin_id);
        match self {
            Self::All => true,
            Self::Desktop(ids) => !manifest.effective_workspaces().is_empty() || named(ids),
            Self::Only(ids) => named(ids),
        }
    }
}

/// 已启用、有 Worker、有 Skill 且 Skill 开着：签发后 Agent 才真的用得上它。
/// 本平台不开放插件时一律不可接入（整份拷贝数据目录带来的已启用插件也一样）。
pub(crate) fn is_activatable(state: &AppState, record: &PluginRecord) -> bool {
    crate::plugin::availability::open()
        && record.status == "enabled"
        && !record.manifest.workers.is_empty()
        && crate::plugin::skill::skill_entrypoint(&record.manifest).is_some()
        && crate::plugin::skill::is_enabled(&state.skills_dir(), &record.plugin_id)
}

/// 按 `selection` 签发 Activation；`already_bound` 里的插件（已有 Surface 绑定）跳过。
pub(crate) fn activation_bindings(
    state: &AppState,
    selection: Selection<'_>,
    already_bound: &HashSet<String>,
) -> rusqlite::Result<Vec<PluginBindingRequest>> {
    let records = state.plugin_manager.registry().list()?;
    Ok(records
        .into_iter()
        .filter(|record| {
            !already_bound.contains(&record.plugin_id)
                && is_activatable(state, record)
                && selection.admits(&record.manifest, &record.plugin_id)
        })
        .map(|record| PluginBindingRequest {
            kind: PluginBindingKind::Activation,
            instance_id: format!("activation:{}", record.plugin_id),
            skill_name: format!("plugin.{}", record.plugin_id),
            plugin_id: record.plugin_id,
            plugin_version: record.version,
            workspace_id: None,
            snapshot_version: None,
        })
        .collect())
}

/// 常驻插件并上点名的插件，去重且保持先常驻后点名的顺序。
pub(crate) fn with_resident(resident: &[String], named: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    resident
        .iter()
        .chain(named)
        .filter(|id| seen.insert(id.as_str()))
        .cloned()
        .collect()
}

/// 前端只点名本对话激活的插件；常驻名单以宿主配置为准，在这里并入。
pub(super) async fn append_activation_bindings(
    state: &AppState,
    request: &mut SendMessageRequest,
) -> CommandResult<()> {
    let bindings = request.plugin_bindings.get_or_insert_with(Vec::new);
    let bound_plugins = bindings
        .iter()
        .map(|binding| binding.plugin_id.clone())
        .collect::<std::collections::HashSet<_>>();
    let named = match request.activated_plugin_ids.take() {
        Some(ids) => {
            let config = state.user_config.read().await;
            Some(with_resident(&config.resident_plugin_ids, &ids))
        }
        None => None,
    };
    let selection = named.as_deref().map_or(Selection::All, Selection::Desktop);
    let issued = activation_bindings(state, selection, &bound_plugins).map_err(|_| {
        SerializableError::new("PLUGIN_WORKSPACE_BINDING_INVALID", "插件注册信息不可用")
    })?;
    bindings.extend(issued);
    if bindings.is_empty() {
        request.plugin_bindings = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::manifest::tests_platforms::parse_repo_manifest;

    fn example_manifest(relative: &str) -> PluginManifest {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(relative)
            .join(crate::plugin::layout::MANIFEST_FILE);
        // 示例清单没声明 Linux，那里 `parse` 会按平台拒；接入选择和平台无关，照样要验。
        parse_repo_manifest(&std::fs::read(path).expect("example manifest"))
    }

    fn without_workspaces(mut manifest: PluginManifest) -> PluginManifest {
        manifest.workspaces.clear();
        if let Some(contributions) = manifest.contributions.as_mut() {
            contributions.workspaces.clear();
        }
        manifest
    }

    #[test]
    fn headless_plugins_are_activated_only_when_the_chat_asks_for_them() {
        let headless = without_workspaces(example_manifest("../plugin/examples/worker-ocr"));
        assert!(headless.effective_workspaces().is_empty());
        let id = "example.worker-ocr";
        let named = [id.to_owned()];

        assert!(Selection::All.admits(&headless, id));
        assert!(!Selection::Desktop(&[]).admits(&headless, id));
        assert!(Selection::Desktop(&named).admits(&headless, id));

        let with_workspace = example_manifest("../plugin/examples/worker-ocr");
        assert!(!with_workspace.effective_workspaces().is_empty());
        assert!(Selection::Desktop(&[]).admits(&with_workspace, id));
    }

    #[test]
    fn remote_turns_only_get_the_plugins_they_named() {
        let with_workspace = example_manifest("../plugin/examples/worker-ocr");
        let id = "example.worker-ocr";
        assert!(
            !Selection::Only(&[]).admits(&with_workspace, id),
            "远程没有工作区界面，有界面的插件也不能默认接入"
        );
        assert!(Selection::Only(&[id.to_owned()]).admits(&with_workspace, id));
    }

    #[test]
    fn resident_and_named_ids_merge_without_duplicates() {
        let resident = ["a".to_owned(), "b".to_owned()];
        let named = ["b".to_owned(), "c".to_owned()];
        assert_eq!(with_resident(&resident, &named), ["a", "b", "c"]);
    }
}
