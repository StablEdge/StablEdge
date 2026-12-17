//! 工作室预览的默认授予：启动预览时按「预览支持名单」授予预览包 manifest 声明过的能力。
//!
//! 授予规则与正式安装相同，只是不弹授权页、可选项一律视为已同意、且限于预览支持名单。
//! 名单外的能力（`files.dialog`、`runtime.ai`、`editor.write_document`、`agent.capture`、
//! `ui.window*`、`fs.source.read`、`service.invoke` 等）不授予，调用照现有的权限拒绝返回；
//! 「预览不支持」的提示由前端给。Worker 调用本身不看这份名单。

use crate::plugin::host_permissions::{
    HOST_PERMISSION_NET_FETCH, HOST_PERMISSION_NET_LOCAL, HOST_PERMISSION_SYSTEM_METRICS_READ,
    PERMISSION_STORAGE_BLOB,
};
pub(super) use crate::plugin::host_permissions::{
    PERMISSION_AGENT_CONTEXT, PERMISSION_AGENT_EVENTS, PERMISSION_STORAGE_KV,
};
use crate::plugin::workspace::{surface_granted_capabilities, PreviewBinding};

pub(super) const PERMISSION_AGENT_TRIGGER: &str = "agent.trigger";
pub(super) const PERMISSION_UI_OPEN_EXTERNAL: &str = "ui.open_external";

/// 预览支持名单（Q-65 选 B 后定稿）。登记的授予集合 = manifest 声明的 ∩ 这份名单。
pub(super) const PREVIEW_SUPPORTED_CAPABILITIES: &[&str] = &[
    PERMISSION_STORAGE_KV,
    PERMISSION_STORAGE_BLOB,
    HOST_PERMISSION_NET_FETCH,
    HOST_PERMISSION_NET_LOCAL,
    HOST_PERMISSION_SYSTEM_METRICS_READ,
    PERMISSION_AGENT_TRIGGER,
    PERMISSION_AGENT_CONTEXT,
    PERMISSION_AGENT_EVENTS,
    PERMISSION_UI_OPEN_EXTERNAL,
];

/// 按名单授予，返回给前端的授予清单（界面一侧，见 `surface_granted_capabilities`）。
/// 没有界面会话（`workspace_id` 为空）时界面清单为空；登记里的授予照样生效，供 Worker 侧判定。
pub(super) fn grant_preview(binding: &PreviewBinding, workspace_id: Option<&str>) -> Vec<String> {
    let granted = binding.grant(PREVIEW_SUPPORTED_CAPABILITIES);
    match workspace_id {
        Some(workspace_id) => {
            surface_granted_capabilities(binding.manifest(), &granted, workspace_id)
        }
        None => Vec::new(),
    }
}

#[cfg(test)]
#[path = "preview_grants_tests.rs"]
mod tests;
