//! 推荐 CLI 目录安装（方案 C 支10b）的线上常量：字面值逐字照抄宿主
//! `tui_bridge/protocol_cli_catalog.rs`。能力串宿主必须明确列出才算有（老宿主没有这些方法）。
//!
//! 目录视图与计划同图形版能力页「推荐」区的 IPC（camelCase，见 [`view`]）。

/// 方法名。
pub mod methods {
    pub const LIST: &str = "cli.catalog.list";
    pub const PLAN: &str = "cli.catalog.plan";
    pub const INSTALL: &str = "cli.catalog.install";
}

/// `hello.host.capabilities` 里的能力串。
pub const CAPABILITY: &str = "cli.catalog";

/// 客户端要分支处理的错误码。
pub mod codes {
    /// 安装时带的 `plan_hash` 和宿主现在的计划对不上；错误对象带新的 `plan` 与 `plan_hash`。
    pub const PLAN_STALE: &str = "TUI_BRIDGE_CLI_CATALOG_PLAN_STALE";
}

/// 请求与应答字段名（蛇形）。
pub mod fields {
    pub const ID: &str = "id";
    pub const CONFIRM: &str = "confirm";
    pub const ENTRIES: &str = "entries";
    pub const SUMMARY: &str = "summary";
    pub const PLAN: &str = "plan";
    pub const PLAN_HASH: &str = "plan_hash";
    pub const ENTRY: &str = "entry";
    pub const INSTALLED: &str = "installed";
    pub const NAME: &str = "name";
}

/// 目录视图与计划视图的字段（图形版 camelCase）。
pub mod view {
    pub const ID: &str = "id";
    pub const BIN: &str = "bin";
    pub const SOURCE: &str = "source";
    pub const PACKAGE: &str = "package";
    pub const VERSION: &str = "version";
    pub const SUPPORTED: &str = "supported";
    pub const REGISTERED_NAME: &str = "registeredName";
    pub const COMMAND: &str = "command";
    pub const ARGS: &str = "args";
    pub const INSTALL_ENV_NAMES: &str = "installEnvNames";
    pub const RISK: &str = "risk";
}

/// 宿主的风险码（`cli/install/constants.rs` 的 `RISK_*`）。
pub mod risks {
    pub const RUNS_INSTALL_SCRIPTS: &str = "runs_install_scripts";
    pub const EXISTING_ENTRY_KEPT: &str = "existing_entry_kept";
}
