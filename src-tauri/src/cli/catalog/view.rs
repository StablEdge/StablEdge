//! 推荐目录的只读视图（`cli_catalog_list`）：条目数据 + 本机登记情况，不含命令模板和环境变量值。

use super::super::codes::CliResult;
use super::super::install::dto::InstallSource;
use super::super::install::resolve::source_name;
use super::super::store;
use super::super::types::CliToolEntry;
use super::plan;
use super::register;
use super::types::{
    CatalogItem, CliCatalogEntry, CliCatalogKind, CliCatalogLoginKind, CliCatalogView, LoginSpec,
    RemoteMcpCatalogEntry,
};
use std::path::Path;

fn source_label(source: InstallSource) -> Option<String> {
    plan::mode(source)
        .ok()
        .map(|mode| source_name(mode).to_owned())
}

fn cli_view(entry: &CliCatalogEntry, registered: &[CliToolEntry]) -> CliCatalogView {
    let (login, has_setup) = match &entry.login {
        LoginSpec::DeviceCode { setup, .. } => (CliCatalogLoginKind::DeviceCode, setup.is_some()),
        LoginSpec::Terminal { .. } => (CliCatalogLoginKind::Terminal, false),
    };
    CliCatalogView {
        id: entry.id.clone(),
        kind: CliCatalogKind::Cli,
        display_name_key: entry.display_name_key.clone(),
        identity_bearing: entry.identity_bearing,
        login,
        has_setup,
        source: source_label(entry.source),
        package: Some(entry.package.clone()),
        version: Some(entry.version.clone()),
        bin: Some(entry.bin.clone()),
        supported: Some(entry.supported.clone()),
        preset_summary_key: Some(entry.preset_summary_key.clone()),
        url: None,
        registered_name: register::bound(registered, entry).map(|tool| tool.name.clone()),
        pending_verification: entry.pending_verification.clone(),
    }
}

/// 远程 MCP 条目：登录按钮走 P2b 的 MCP OAuth；登记情况由 P2b 的 MCP 服务器记录给出（这里为空）。
fn remote_view(entry: &RemoteMcpCatalogEntry) -> CliCatalogView {
    CliCatalogView {
        id: entry.id.clone(),
        kind: CliCatalogKind::RemoteMcp,
        display_name_key: entry.display_name_key.clone(),
        identity_bearing: entry.identity_bearing,
        login: CliCatalogLoginKind::McpOauth,
        has_setup: false,
        source: None,
        package: None,
        version: None,
        bin: None,
        supported: None,
        preset_summary_key: None,
        url: Some(entry.url.clone()),
        registered_name: None,
        pending_verification: entry.pending_verification.clone(),
    }
}

pub fn views(items: &[CatalogItem], registered: &[CliToolEntry]) -> Vec<CliCatalogView> {
    items
        .iter()
        .map(|item| match item {
            CatalogItem::Cli(entry) => cli_view(entry, registered),
            CatalogItem::RemoteMcp(entry) => remote_view(entry),
        })
        .collect()
}

pub fn list(user_root: &Path) -> CliResult<Vec<CliCatalogView>> {
    Ok(views(super::all(), &store::load(user_root)?))
}
