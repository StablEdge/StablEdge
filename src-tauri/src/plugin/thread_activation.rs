//! Q314「接入本对话」卡片的宿主判定（B 方案：点「接入」后从下一条消息开始生效）。
//!
//! sidecar 在目标插件不在本轮绑定里时经 `/secure/plugin/activation/check` 拿判定，决定弹哪种卡；
//! 卡片上的「接入」按钮走命令 `plugin_thread_activate` 重复校验（点击时档位、授权可能已变），
//! 通过后由前端写入 `activatedByThread`，下一条消息才随 `activated_plugin_ids` 签发。
//!
//! 判定只依赖 user_root 与对话安全档来源，不依赖 `AppHandle`，网关路由与 Tauri 命令共用。
//! 准入条件与 `commands/agent/activation.rs::is_activatable` 一致：已启用、有 Worker、有 Skill
//! 且 Skill 开着。手机放宽档下 unrestricted 插件拒绝接入（与 `plugin.toggle` 第 2 层拦截同口径）；
//! 声明了本电脑模式（`dev_unrestricted`）但还没授予的，不接入，卡片改为「去设置授权」。

use std::path::Path;

use serde::Serialize;

use super::manifest::{PluginManifest, PluginWorkerIsolation};
use super::registry::STATUS_ENABLED;
use super::{skill, worker_policy_grants};
use crate::state::paths;
use crate::storage::db::user_schema::open_user_db;
use crate::thread_safety::{plugin_guard, Source};

/// 卡片「接入」成功后的回执，也是 check 路由里附带的插件信息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct PluginThreadActivation {
    pub plugin_id: String,
    pub name: String,
    pub display_name: Option<String>,
}

/// 判定类别；`as_str` 与 sidecar `plugin_worker_constants.py` 的 `ACTIVATION_STATUS_*` 同值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ThreadActivationStatus {
    Ready,
    NotActivatable,
    NeedsLocalGrant,
    MobileRelaxed,
}

impl ThreadActivationStatus {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::NotActivatable => "not_activatable",
            Self::NeedsLocalGrant => "needs_local_grant",
            Self::MobileRelaxed => "mobile_relaxed",
        }
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct ThreadActivationVerdict {
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin: Option<PluginThreadActivation>,
}

fn verdict(
    status: ThreadActivationStatus,
    plugin: Option<PluginThreadActivation>,
) -> ThreadActivationVerdict {
    ThreadActivationVerdict {
        status: status.as_str(),
        plugin,
    }
}

/// 读注册表里的状态与清单；未安装（或只剩卸载墓碑）返回 `None`。
fn load_manifest(
    root: &Path,
    plugin_id: &str,
) -> rusqlite::Result<Option<(String, PluginManifest)>> {
    let conn = open_user_db(root)?;
    let row = conn
        .query_row(
            "SELECT status, manifest_json FROM plugin_registry WHERE plugin_id=?1",
            [plugin_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .ok();
    Ok(row.and_then(|(status, raw)| {
        serde_json::from_str::<PluginManifest>(&raw)
            .ok()
            .map(|manifest| (status, manifest))
    }))
}

/// 纯判定，与 DB 解耦便于单测。`unrestricted_grant` = 该插件在 `plugin_worker_grant`
/// 里有生效的 unrestricted 授权（`plugin_guard::is_unrestricted` 同一集合）。
fn decide(
    status: &str,
    manifest: &PluginManifest,
    skill_enabled: bool,
    unrestricted_grant: bool,
    source: Source,
) -> ThreadActivationStatus {
    let activatable = status == STATUS_ENABLED
        && !manifest.workers.is_empty()
        && skill::skill_entrypoint(manifest).is_some()
        && skill_enabled;
    if !activatable {
        return ThreadActivationStatus::NotActivatable;
    }
    if source == Source::Mobile && unrestricted_grant {
        return ThreadActivationStatus::MobileRelaxed;
    }
    let declares_local = manifest
        .workers
        .iter()
        .any(|worker| worker.isolation == PluginWorkerIsolation::DevUnrestricted);
    if declares_local && !unrestricted_grant {
        return ThreadActivationStatus::NeedsLocalGrant;
    }
    ThreadActivationStatus::Ready
}

/// 「接入本对话」的完整判定：注册表 + Skill 开关 + 授权 + 对话安全档来源。
pub(crate) fn check_thread_activation(
    root: &Path,
    thread_id: &str,
    plugin_id: &str,
) -> rusqlite::Result<ThreadActivationVerdict> {
    let Some((status, manifest)) = load_manifest(root, plugin_id)? else {
        return Ok(verdict(ThreadActivationStatus::NotActivatable, None));
    };
    let info = PluginThreadActivation {
        plugin_id: plugin_id.to_owned(),
        name: manifest.name.clone(),
        display_name: manifest.display_name.clone(),
    };
    let skill_enabled = skill::is_enabled(&root.join(paths::SKILLS), plugin_id);
    let unrestricted_grant = worker_policy_grants::unrestricted_plugin_ids(root)?
        .iter()
        .any(|id| id == plugin_id);
    let source = plugin_guard::source_for_root(root, thread_id);
    let status = decide(
        &status,
        &manifest,
        skill_enabled,
        unrestricted_grant,
        source,
    );
    Ok(verdict(status, Some(info)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLUGIN_ID: &str = "example.activation-card";

    fn manifest(isolation: &str, with_skill: bool) -> PluginManifest {
        let mut value = serde_json::json!({
            "schema_version": 3,
            "plugin_id": PLUGIN_ID,
            "name": "Activation Card",
            "version": "1.0.0",
            "minimum_app_version": "0.4.5",
            "workers": [{
                "id": "main",
                "entrypoint": "payload/workers/main.js",
                "protocol_version": "2.0",
                "isolation": isolation,
                "activation": "on_demand",
                "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
                "execution_policy": "sandbox"
            }],
            "platforms": ["windows-x86_64"],
            "files": {},
            "publisher": "Test"
        });
        if with_skill {
            value["agent_integration"] =
                serde_json::json!({ "skill_entrypoint": "payload/agent/SKILL.md" });
        }
        serde_json::from_value(value).expect("manifest")
    }

    #[test]
    fn ready_only_when_enabled_with_worker_and_skill() {
        let sandbox = manifest("sandboxed_plugin", true);
        assert_eq!(
            decide(STATUS_ENABLED, &sandbox, true, false, Source::Global),
            ThreadActivationStatus::Ready
        );
        assert_eq!(
            decide("disabled", &sandbox, true, false, Source::Global),
            ThreadActivationStatus::NotActivatable
        );
        assert_eq!(
            decide(STATUS_ENABLED, &sandbox, false, false, Source::Global),
            ThreadActivationStatus::NotActivatable,
            "Skill 被关掉时不可接入"
        );
        let no_skill = manifest("sandboxed_plugin", false);
        assert_eq!(
            decide(STATUS_ENABLED, &no_skill, true, false, Source::Global),
            ThreadActivationStatus::NotActivatable
        );
        let mut no_worker = sandbox.clone();
        no_worker.workers.clear();
        assert_eq!(
            decide(STATUS_ENABLED, &no_worker, true, false, Source::Global),
            ThreadActivationStatus::NotActivatable
        );
    }

    #[test]
    fn phone_relaxed_conversation_refuses_unrestricted_plugins() {
        let local = manifest("dev_unrestricted", true);
        assert_eq!(
            decide(STATUS_ENABLED, &local, true, true, Source::Mobile),
            ThreadActivationStatus::MobileRelaxed
        );
        assert_eq!(
            decide(STATUS_ENABLED, &local, true, true, Source::Desktop),
            ThreadActivationStatus::Ready,
            "桌面放宽档不受影响"
        );
        let sandbox = manifest("sandboxed_plugin", true);
        assert_eq!(
            decide(STATUS_ENABLED, &sandbox, true, false, Source::Mobile),
            ThreadActivationStatus::Ready,
            "手机放宽只拦 unrestricted 插件"
        );
    }

    #[test]
    fn local_mode_without_grant_goes_to_settings_instead() {
        let local = manifest("dev_unrestricted", true);
        assert_eq!(
            decide(STATUS_ENABLED, &local, true, false, Source::Global),
            ThreadActivationStatus::NeedsLocalGrant
        );
        assert_eq!(
            decide(STATUS_ENABLED, &local, true, false, Source::Mobile),
            ThreadActivationStatus::NeedsLocalGrant,
            "没授予本电脑模式时不在 U 集合里，手机档下也先去授权"
        );
        assert_eq!(
            decide(STATUS_ENABLED, &local, true, true, Source::Global),
            ThreadActivationStatus::Ready
        );
    }
}
