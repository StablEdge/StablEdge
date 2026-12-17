//! MCP 安装模块的源码表（[`MCP_INSTALL_SOURCES`]）与源码里禁止出现的写法（[`MCP_INSTALL_FORBIDDEN`]）。
//! `include_str!` 路径相对本目录 `exec_cap_route_tables/`，比 `server/` 多一层 `../`。

use super::sources::MCP_INSTALL;

/// `mcp/install` 模块与它的网关路由的全部源文件：(相对 `src-tauri/src` 的路径, 源码)。
/// `mcp/install/mod.rs` 里声明的每个子模块都必须列在这里（`mcp_install_sources_cover_every_submodule`）。
pub(in super::super) const MCP_INSTALL_SOURCES: &[(&str, &str)] = &[
    (
        "mcp/install/mod.rs",
        include_str!("../../../mcp/install/mod.rs"),
    ),
    (
        "mcp/install/commit.rs",
        include_str!("../../../mcp/install/commit.rs"),
    ),
    (
        "mcp/install/constants.rs",
        include_str!("../../../mcp/install/constants.rs"),
    ),
    (
        "mcp/install/contract_tests.rs",
        include_str!("../../../mcp/install/contract_tests.rs"),
    ),
    (
        "mcp/install/dto.rs",
        include_str!("../../../mcp/install/dto.rs"),
    ),
    (
        "mcp/install/fields.rs",
        include_str!("../../../mcp/install/fields.rs"),
    ),
    (
        "mcp/install/fields_tests.rs",
        include_str!("../../../mcp/install/fields_tests.rs"),
    ),
    (
        "mcp/install/preview.rs",
        include_str!("../../../mcp/install/preview.rs"),
    ),
    (
        "mcp/install/risk.rs",
        include_str!("../../../mcp/install/risk.rs"),
    ),
    (
        "mcp/install/tests.rs",
        include_str!("../../../mcp/install/tests.rs"),
    ),
    (
        "mcp/install/token.rs",
        include_str!("../../../mcp/install/token.rs"),
    ),
    ("security/server/routes/mcp_install.rs", MCP_INSTALL),
];

/// MCP 安装只写 user.db 一行停用、未信任的记录：源码里不许出现启用 / 信任写入，也不许起进程。
pub(in super::super) const MCP_INSTALL_FORBIDDEN: &[&str] = &[
    "enabled = 1",
    "enabled=1",
    "enabled: true",
    "trusted = 1",
    "trusted=1",
    "trusted: true",
    "Command::new",
    "run_oneshot",
    "spawn",
];
