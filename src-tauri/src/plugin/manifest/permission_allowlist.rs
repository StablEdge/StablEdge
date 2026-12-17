//! schema v3 `requested_permissions` 接受的权限名单。从 `validate_v3.rs` 原样搬出，
//! 另加 Q459 的四项（`agent.lite`、`account.*`），按 workspace 授予、不能授给 Worker
//! （Worker 名单见 `host_permissions::WORKER_GRANTABLE_PERMISSIONS`，不含这四项）。

use crate::plugin::registry_permissions::{
    PERMISSION_ACCOUNT_BALANCE, PERMISSION_ACCOUNT_USAGE, PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_AGENT_LITE,
};

/// Q459 新增、只能按 workspace 授予的界面权限。
const PLUGIN_SURFACE_ACCOUNT_AND_LITE_PERMISSIONS: &[&str] = &[
    PERMISSION_AGENT_LITE,
    PERMISSION_ACCOUNT_BALANCE,
    PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_ACCOUNT_USAGE,
];

// `storage.blob` 只在 schema v3 存在：它让插件把二进制字节写进宿主私有目录，
// 再由宿主同源回吐给 iframe，比 `storage.kv` 的攻击面大。v1/v2 的 legacy
// `capabilities` 列表刻意不收它，老包无法通过改字符串拿到这条通道。
pub(super) fn allowed_permission(value: &str) -> bool {
    matches!(
        value,
        "fs.source.read"
            | "net.fetch"
            | "net.local"
            | "storage.kv"
            | "storage.blob"
            | "events.connect"
            | "files.dialog"
            | "runtime.ai"
            | "agent.context"
            | "agent.events"
            | "ui.open_external"
            | "agent.trigger"
            | "agent.capture"
            | "service.invoke"
            | "system.metrics.read"
    ) || PLUGIN_SURFACE_ACCOUNT_AND_LITE_PERMISSIONS.contains(&value)
        || super::validate_v3_surfaces::is_surface_permission(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::host_permissions::{can_target_host, WORKER_GRANTABLE_PERMISSIONS};
    use crate::plugin::registry_permissions::is_workspace_scoped_permission;

    #[test]
    fn q459_permissions_are_accepted_and_workspace_scoped() {
        for permission in PLUGIN_SURFACE_ACCOUNT_AND_LITE_PERMISSIONS {
            assert!(allowed_permission(permission), "{permission}");
            assert!(is_workspace_scoped_permission(permission), "{permission}");
            // 写在 `worker: "host"` 下声明时须能通过 manifest 校验。
            assert!(can_target_host(permission), "{permission}");
        }
    }

    #[test]
    fn q459_permissions_are_not_worker_grantable() {
        for permission in PLUGIN_SURFACE_ACCOUNT_AND_LITE_PERMISSIONS {
            assert!(
                !WORKER_GRANTABLE_PERMISSIONS.contains(permission),
                "{permission}"
            );
        }
    }

    #[test]
    fn unknown_account_permission_is_still_rejected() {
        assert!(!allowed_permission("account.profile"));
        assert!(!allowed_permission("agent.lite.send"));
    }
}
