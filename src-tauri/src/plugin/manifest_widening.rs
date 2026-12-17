//! 判断新清单相对旧清单有没有「扩权」：内置插件随应用升级时，没有扩权才保持启用。
//!
//! 仓库里没有现成的清单权限 diff（用户包升级一律停用，不需要比较），这里按「宁严勿松」写：
//! 只有完全相同或只删不增才算没扩权，拿不准的变化一律算扩权，让用户重新同意。
//! 执行策略的放宽沿用用户授予时的同一判定 [`ensure_policy_grantable`]，权限集合沿用
//! [`PluginManifest::effective_permissions`]。

use std::collections::BTreeSet;

use super::installer::SOURCE_BUILTIN;
use super::manifest::{PluginManifest, PluginRequestedPermission};
use super::registry::{PluginRecord, STATUS_ENABLED};
use super::worker_policy_grants::ensure_policy_grantable;
use crate::plugin_worker::types::WorkerExecutionPolicy;

/// 需要用户单独同意的执行策略；sandbox 是默认档，不算放宽。
const RELAXED_POLICIES: [WorkerExecutionPolicy; 2] = [
    WorkerExecutionPolicy::Trusted,
    WorkerExecutionPolicy::Unrestricted,
];

/// 内置插件升级能否保持启用：本次和原记录都是内置来源、原记录已启用、新清单没有扩权。
/// 新装（没有原记录）、卸载墓碑、用户自装包都不满足。
pub(super) fn builtin_upgrade_keeps_enabled(
    source: &str,
    previous: Option<&PluginRecord>,
    next: &PluginManifest,
) -> bool {
    source == SOURCE_BUILTIN
        && previous.is_some_and(|record| {
            record.source == SOURCE_BUILTIN
                && record.status == STATUS_ENABLED
                && !widens(&record.manifest, next)
        })
}

/// `next` 相对 `previous` 有任何一项扩权就返回 true。
fn widens(previous: &PluginManifest, next: &PluginManifest) -> bool {
    schema_changed(previous, next)
        || permissions_widen(previous, next)
        || workers_widen(previous, next)
        || network_widens(previous, next)
        || workspaces_widen(previous, next)
        || background_widens(previous, next)
        || credentials_widen(previous, next)
        || ai_runtime_changed(previous, next)
}

/// schema 版本变了，权限模型（v2 capabilities / v3 requested_permissions）跟着变，不逐项对比。
fn schema_changed(previous: &PluginManifest, next: &PluginManifest) -> bool {
    previous.schema_version != next.schema_version
}

fn permissions_widen(previous: &PluginManifest, next: &PluginManifest) -> bool {
    // 有效权限集合（v2 capabilities、v3 requested_permissions 与隐式 ui.workspace）出现新项。
    if adds(
        previous.effective_permissions(),
        next.effective_permissions(),
    ) {
        return true;
    }
    next.requested_permissions.iter().any(|request| {
        let old = previous
            .requested_permissions
            .iter()
            .find(|old| old.worker == request.worker && old.permission == request.permission);
        match old {
            // 授权按 Worker 落库：同一权限换给别的 Worker 申请，等于新增。
            None => true,
            // 必选会被直接授予，可选转必选是扩权；必选转可选会改变用户确认过的授予方式，
            // 两个方向都重新同意。
            Some(old) if old.optional != request.optional => true,
            // scope 有任何变化都重新同意，不逐字段判断哪个方向更宽。
            Some(old) => scope_value(old) != scope_value(request),
        }
    })
}

fn scope_value(request: &PluginRequestedPermission) -> Option<serde_json::Value> {
    request
        .scope
        .as_ref()
        .and_then(|scope| serde_json::to_value(scope).ok())
}

fn workers_widen(previous: &PluginManifest, next: &PluginManifest) -> bool {
    next.workers.iter().any(|worker| {
        let Some(old) = previous.workers.iter().find(|old| old.id == worker.id) else {
            // 新增 Worker：多一个能执行代码的进程。
            return true;
        };
        // 新清单可授予、旧清单不可授予的放宽策略（trusted、本电脑模式 unrestricted）。
        let relaxed = RELAXED_POLICIES.iter().any(|policy| {
            ensure_policy_grantable(next, &worker.id, policy.as_str()).is_ok()
                && ensure_policy_grantable(previous, &worker.id, policy.as_str()).is_err()
        });
        // 原来只许宿主调用的方法，放开给插件自己调用。
        let host_only_dropped = old
            .host_only_methods
            .iter()
            .any(|method| !worker.is_host_only_method(method));
        relaxed || host_only_dropped
    })
}

/// 宿主会替插件连出去的目标出现新项：v2 域名、面板 / 顶栏 connect、凭据注入 origin、
/// 事件通道地址、网页窗口地址与白名单。
fn network_widens(previous: &PluginManifest, next: &PluginManifest) -> bool {
    adds(network_targets(previous), network_targets(next))
}

fn network_targets(manifest: &PluginManifest) -> BTreeSet<String> {
    let mut targets: BTreeSet<String> = manifest.network_domains.iter().cloned().collect();
    for workspace in manifest.effective_workspaces() {
        targets.extend(workspace.connect.iter().cloned());
    }
    if let Some(contributions) = &manifest.contributions {
        for item in &contributions.topbar_items {
            targets.extend(item.connect.iter().cloned());
        }
        for web in contributions
            .windows
            .iter()
            .filter_map(|window| window.content.as_ref())
        {
            targets.insert(web.url.clone());
            targets.extend(web.allowed_origins.iter().cloned());
        }
    }
    for credential in &manifest.credentials {
        targets.extend(credential.allowed_origins.iter().cloned());
    }
    for channel in &manifest.event_channels {
        targets.insert(channel.url.clone());
    }
    targets
}

fn workspaces_widen(previous: &PluginManifest, next: &PluginManifest) -> bool {
    next.effective_workspaces().iter().any(|workspace| {
        let Some(old) = previous
            .effective_workspaces()
            .iter()
            .find(|old| old.id == workspace.id)
        else {
            // 新面板：面板级授权按面板落库，新面板会直接拿到必选权限。
            return true;
        };
        // 面板改由别的 Worker 承接：面板里的数据会交给一个用户没确认过的进程。
        if old.worker != workspace.worker {
            return true;
        }
        match (&old.drops, &workspace.drops) {
            (_, None) => false,
            // 新声明的拖放入口：宿主会把用户拖进来的文件摆渡给插件。
            (None, Some(_)) => true,
            // 拖放范围变大：文件数、单文件大小或扩展名任何一项放宽。
            (Some(old), Some(drops)) => {
                drops.max_files > old.max_files
                    || drops.max_bytes > old.max_bytes
                    || adds(old.extensions.iter(), drops.extensions.iter())
            }
        }
    })
}

/// 新的后台入口：宿主会在用户不操作时唤醒插件（触发器、长连接），或替它解析新的服务依赖。
fn background_widens(previous: &PluginManifest, next: &PluginManifest) -> bool {
    let triggers = |manifest: &PluginManifest| {
        manifest
            .triggers
            .iter()
            .map(|trigger| trigger.id.clone())
            .collect::<Vec<_>>()
    };
    let channels = |manifest: &PluginManifest| {
        manifest
            .event_channels
            .iter()
            .map(|channel| channel.id.clone())
            .collect::<Vec<_>>()
    };
    let services = |manifest: &PluginManifest| {
        manifest
            .required_services
            .iter()
            .map(|service| (service.service_id.clone(), service.worker.clone()))
            .collect::<Vec<_>>()
    };
    adds(triggers(previous), triggers(next))
        || adds(channels(previous), channels(next))
        || adds(services(previous), services(next))
}

/// 新凭据槽位，或已有槽位换给别的 Worker：宿主会把用户的密钥注入到新的地方。
fn credentials_widen(previous: &PluginManifest, next: &PluginManifest) -> bool {
    let slots = |manifest: &PluginManifest| {
        manifest
            .credentials
            .iter()
            .map(|credential| (credential.id.clone(), credential.worker.clone()))
            .collect::<Vec<_>>()
    };
    adds(slots(previous), slots(next))
}

/// AI 运行时声明决定宿主去哪取源码、装什么依赖；任何变化都等于换了一份要执行的代码。
fn ai_runtime_changed(previous: &PluginManifest, next: &PluginManifest) -> bool {
    let value = |manifest: &PluginManifest| {
        manifest
            .ai_runtime
            .as_ref()
            .map(|runtime| serde_json::to_value(runtime).ok())
    };
    match (value(previous), value(next)) {
        (_, None) => false,
        (None, Some(_)) => true,
        // 序列化失败（None）比不出来，按扩权处理。
        (Some(old), Some(new)) => new.is_none() || old != new,
    }
}

/// `next` 里有 `previous` 没有的元素。
fn adds<T: Ord>(previous: impl IntoIterator<Item = T>, next: impl IntoIterator<Item = T>) -> bool {
    let previous: BTreeSet<T> = previous.into_iter().collect();
    next.into_iter().any(|item| !previous.contains(&item))
}

#[cfg(test)]
#[path = "manifest_widening/tests.rs"]
mod tests;
