//! 宿主事件 `cli_catalog_changed`、`cli_auth_changed`（Rust → 前端，全局广播）。
//! best-effort：应用句柄未注册（测试）时跳过。

use super::catalog::types::CliAuthStatus;
use super::types::CliCatalogChangedPayload;
use crate::ipc::constants::events::{CLI_AUTH_CHANGED, CLI_CATALOG_CHANGED};

/// 登记表变化的摘要；前端只拿它当刷新信号，重新调 `cli_list` / `cli_list_available`。
pub fn payload(name: &str, new: usize, changed: usize, removed: usize) -> CliCatalogChangedPayload {
    let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
    CliCatalogChangedPayload {
        name: name.to_owned(),
        new_tools: count(new),
        changed_tools: count(changed),
        removed_tools: count(removed),
    }
}

pub fn catalog_changed(payload: CliCatalogChangedPayload) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    if let Err(error) = app.emit(CLI_CATALOG_CHANGED, payload) {
        tracing::warn!(%error, "emit cli_catalog_changed failed");
    }
}

/// 推荐目录 CLI 的登录状态变化（只在状态或账号变化时由 `catalog::auth::record` 调用）。
pub fn auth_changed(payload: CliAuthStatus) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    if let Err(error) = app.emit(CLI_AUTH_CHANGED, payload) {
        tracing::warn!(%error, "emit cli_auth_changed failed");
    }
}
