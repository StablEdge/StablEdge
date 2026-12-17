//! 纯终端「推荐 CLI」目录安装（方案 C 支10b）的线上常量：方法名、能力串、桥自己的错误码
//! （`docs/error-codes.md` §92.2）、参数与应答字段名。经 `protocol::cli_catalog` 再导出；分派在
//! `manage/cli_catalog.rs`（前缀 `cli.` 归管理面）。客户端 `tui/src/protocol/cli_catalog.rs`
//! 有同名常量，改名要两边一起改。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。
//!
//! 业务与图形版能力页「推荐」区同一套（`crate::cli::catalog::{view, install}`）：锁精确版本、
//! 复用 `cli_install` 的模板与安装器白名单、全局安装锁、装完检查版本范围。远程 MCP 条目不在这里列。

/// 方法名。
pub(super) mod methods {
    /// 推荐目录里的本机 CLI 条目（能力 `cli.catalog`）：`{}` → `{entries: [CliCatalogView + summary]}`；视图同图形版 `cli_catalog_list`（camelCase），`summary` 是条目预置的用途说明（中英两段，`|` 分隔）。
    pub const LIST: &str = "cli.catalog.list";
    /// 安装前的计划（只算不执行）：`{id}` → `{plan: CliCatalogPlanView, plan_hash}`；`plan` 同图形版 `cli_catalog_plan`（程序、参数、来源、锁定版本、安装时追加的环境变量名、风险码）。
    pub const PLAN: &str = "cli.catalog.plan";
    /// 一键安装（写，用户看过计划并确认后才调）：`{id, plan_hash, confirm: true}` → `CliCatalogInstallResult`（`installed: false` = 沿用已装好的同名 CLI）。宿主重算计划，哈希对不上回 `TUI_BRIDGE_CLI_CATALOG_PLAN_STALE`，什么都不装。成功后广播 `manage_changed {kind: "cli"}`。
    pub const INSTALL: &str = "cli.catalog.install";
}

/// `hello.host.capabilities` 里追加的能力串（两种宿主都列）。
pub(super) mod capabilities {
    /// 推荐目录的列表、计划与一键安装。
    pub const CATALOG: &str = "cli.catalog";
}

/// 本族自己的错误码；目录与安装的错误原样回 `LOCAL_CLI_*`。
pub(super) mod codes {
    /// `cli.catalog.install` 带的 `plan_hash` 与宿主现在算出的计划不一致（目录数据、安装器位置或设置变了）。什么都没装；错误对象另带新的 `plan` 与 `plan_hash`。
    /// 处理：把新计划重新给用户看、再确认一次，带新的 `plan_hash` 重调。
    pub const PLAN_STALE: &str = "TUI_BRIDGE_CLI_CATALOG_PLAN_STALE";
}

/// 参数与应答字段名。
pub(super) mod fields {
    pub const ID: &str = "id";
    pub const ENTRIES: &str = "entries";
    pub const SUMMARY: &str = "summary";
    pub const PLAN: &str = "plan";
    /// 冻结计划的哈希（方式、包名、程序、参数）。
    pub const PLAN_HASH: &str = "plan_hash";
}

/// 本族的文案键（`tui.json` 的 `bridge.*`）。
pub(super) mod keys {
    pub const PLAN_STALE: &str = "tui:bridge.cliCatalogPlanStale";
}
