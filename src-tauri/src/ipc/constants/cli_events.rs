//! 本地 CLI 登记的宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。codegen 枚举源是本模块的 [`CLI_ALL`]，
//! 由 `codegen_ipc::host_events` 并入 `HOST_EVENT`（`events::ALL` 里不再重复登记）。

/// 本地 CLI 登记表有变化（扫描、添加、修改、启用、删除、重新检测）。详见 `docs/events.md` §2.32.1（紧接 §2.32 本地 MCP）。
///
/// payload: `CliCatalogChangedPayload { name, new_tools, changed_tools, removed_tools }`（`cli::types`，
/// 与 `McpCatalogChangedPayload` 同形）；全窗口广播，`name` 为空表示整表。
pub const CLI_CATALOG_CHANGED: &str = "cli_catalog_changed";

/// 推荐目录 CLI 的登录状态有变化（查询、登录结束、版本 / 安装变化）。详见 `docs/events.md` §2.32.2。
///
/// payload: `CliAuthStatus { catalogId, state, accountLabel, checkedAt }`（`cli::catalog::types`）；
/// 全窗口广播，只在状态或账号变化时发（检测时间变了不发）。
pub const CLI_AUTH_CHANGED: &str = "cli_auth_changed";

/// codegen 枚举源，并入 `events::ALL` 之后输出（见 `codegen_ipc::host_events`）。规则同 `events::ALL`。
pub const CLI_ALL: &[(&str, &str)] = &[
    ("CLI_CATALOG_CHANGED", CLI_CATALOG_CHANGED),
    ("CLI_AUTH_CHANGED", CLI_AUTH_CHANGED),
];

#[cfg(test)]
mod tests {
    #[test]
    fn names_are_snake_case_and_do_not_clash_with_events() {
        for &(name, value) in super::CLI_ALL {
            assert!(
                value.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{name}: {value}"
            );
            assert!(super::super::events::ALL
                .iter()
                .all(|&(n, v)| n != name && v != value));
        }
    }
}
