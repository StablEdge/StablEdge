//! 官方 CLI / 远程 MCP 推荐目录（0.4.7 P2，方案 §A3、§2.2～§2.4、§A7、§A8）。
//!
//! - 条目是 `data/*.json` 里的纯数据（编译进宿主，不落盘）；供应商名、包名、命令模板只在数据里，
//!   本模块的代码不按条目 id 分支；
//! - [`install`]：用户在界面点「安装」= 确认（`ExecOrigin::User`，不签 Agent 审批票据），复用
//!   `cli_install` 的计划、白名单、安装锁、`run_oneshot` 与定位，登记时 `enabled=true`、记 `catalog_id`；
//! - [`login`]：设备码（后台跑、只把授权链接交给前端）或可见终端（用户在 CLI 自己的窗口里完成）；
//!   本人可以提前结束宿主侧的等待（[`login_cancel`]）；
//! - [`auth`]：只读状态命令判断登录态，状态只在内存，变化时广播 `cli_auth_changed`；
//! - 远程 MCP 条目（`kind=remote_mcp`）只登记数据，连接 / 登录走 P2b 的通用 MCP OAuth。

pub mod auth;
#[cfg(test)]
mod auth_tests;
#[cfg(test)]
mod catalog_tests;
pub mod constants;
pub mod exec;
pub mod install;
pub mod login;
pub mod login_cancel;
pub mod plan;
#[cfg(test)]
mod plan_tests;
pub mod register;
pub mod types;
pub mod version;
pub mod view;
mod visible_terminal;

use super::codes::{CliError, CliResult, LOCAL_CLI_CATALOG_NOT_FOUND};
use super::constants::{SUMMARY_MAX_CHARS, VERSION_ARG};
use super::identity_rules::{self, Verdict};
use super::validate;
use std::sync::LazyLock;
use types::{CatalogItem, CliCatalogEntry, LoginSpec};

/// 内置目录数据：(文件名, 内容)。新增条目只加数据文件和这里一行。
const CATALOG_SOURCES: &[(&str, &str)] = &[
    ("lark-cli.json", include_str!("data/lark-cli.json")),
    ("dws.json", include_str!("data/dws.json")),
    ("glab.json", include_str!("data/glab.json")),
    ("linear-mcp.json", include_str!("data/linear-mcp.json")),
];

static CATALOG: LazyLock<Vec<CatalogItem>> = LazyLock::new(|| load(CATALOG_SOURCES));

/// 解析并校验；坏条目记日志后跳过（`catalog_tests` 保证内置数据全部合格）。
fn load(sources: &[(&str, &str)]) -> Vec<CatalogItem> {
    let mut items: Vec<CatalogItem> = Vec::new();
    for (file, raw) in sources {
        match parse(raw).and_then(|item| unique(&items, item)) {
            Ok(item) => items.push(item),
            Err(error) => tracing::error!(file, %error, "invalid built-in cli catalog entry"),
        }
    }
    items
}

pub(crate) fn parse(raw: &str) -> Result<CatalogItem, String> {
    let item: CatalogItem = serde_json::from_str(raw).map_err(|error| error.to_string())?;
    if let CatalogItem::Cli(entry) = &item {
        check_cli(entry)?;
    }
    Ok(item)
}

fn unique(items: &[CatalogItem], item: CatalogItem) -> Result<CatalogItem, String> {
    let bin = |item: &CatalogItem| match item {
        CatalogItem::Cli(entry) => Some(entry.bin.clone()),
        CatalogItem::RemoteMcp(_) => None,
    };
    let clash = items
        .iter()
        .any(|other| other.id() == item.id() || (bin(other).is_some() && bin(other) == bin(&item)));
    if clash {
        return Err(format!("duplicate catalog id or bin `{}`", item.id()));
    }
    Ok(item)
}

/// argv（不含程序名）会被 P3 闸门判成禁用。目录只给 `identity_bearing`，禁用规则在
/// `cli/identity_rules.json` 的同 id 条目里（前缀 + 旗标，口径与执行闸门一致）。
pub fn hits_denied(entry: &CliCatalogEntry, argv: &[String]) -> bool {
    identity_rules::judge_argv(&entry.id, argv) == Verdict::Denied
}

/// 我们自己会跑的 argv（登录、状态）。
pub fn own_argvs(entry: &CliCatalogEntry) -> Vec<&[String]> {
    let mut argvs: Vec<&[String]> = vec![&entry.auth_status.argv];
    match &entry.login {
        LoginSpec::DeviceCode {
            start, poll, setup, ..
        } => {
            argvs.extend([start.as_slice(), poll.as_slice()]);
            argvs.extend(setup.as_deref());
        }
        LoginSpec::Terminal { argv } => argvs.push(argv),
    }
    argvs
}

fn check_cli(entry: &CliCatalogEntry) -> Result<(), String> {
    validate::name(&entry.bin).map_err(|error| error.message)?;
    let summary_ok = entry.preset_summary.chars().count() <= SUMMARY_MAX_CHARS;
    let checks = [
        (!entry.id.trim().is_empty(), "id is empty"),
        (version::is_exact(&entry.version), "version is not exact"),
        (
            version::is_supported(Some(&entry.version), &entry.supported),
            "locked version is outside the supported range",
        ),
        (
            entry.version_probe == [VERSION_ARG],
            "only `--version` probes are supported",
        ),
        (summary_ok, "preset summary is too long"),
        (
            own_argvs(entry)
                .iter()
                .all(|argv| !argv.is_empty() && !hits_denied(entry, argv)),
            "a login / status argv is empty or hits a denied subcommand",
        ),
    ];
    match checks.iter().find(|(ok, _)| !ok) {
        Some((_, message)) => Err(format!("{}: {message}", entry.id)),
        None => Ok(()),
    }
}

pub fn all() -> &'static [CatalogItem] {
    &CATALOG
}

pub fn find(id: &str) -> CliResult<&'static CatalogItem> {
    all().iter().find(|item| item.id() == id).ok_or_else(|| {
        CliError::coded(
            LOCAL_CLI_CATALOG_NOT_FOUND,
            format!("catalog entry `{id}` not found"),
        )
    })
}

/// 只要本机 CLI 条目；远程 MCP 条目也按「没有这个 CLI 条目」报。
pub fn find_cli(id: &str) -> CliResult<&'static CliCatalogEntry> {
    match find(id)? {
        CatalogItem::Cli(entry) => Ok(entry),
        CatalogItem::RemoteMcp(_) => Err(CliError::coded(
            LOCAL_CLI_CATALOG_NOT_FOUND,
            format!(
                "catalog entry `{id}` is a remote MCP connection; connect it through MCP OAuth"
            ),
        )),
    }
}

pub fn cli_entries() -> impl Iterator<Item = &'static CliCatalogEntry> {
    all().iter().filter_map(|item| match item {
        CatalogItem::Cli(entry) => Some(entry.as_ref()),
        CatalogItem::RemoteMcp(_) => None,
    })
}

/// 扫描时额外找的命令名（目录里的 CLI）。
pub fn scan_names() -> impl Iterator<Item = &'static str> {
    cli_entries().map(|entry| entry.bin.as_str())
}

/// 扫描新建条目时按名字预填的用途说明。
pub fn preset_summary(name: &str) -> Option<&'static str> {
    cli_entries()
        .find(|entry| entry.bin == name)
        .map(|entry| entry.preset_summary.as_str())
}
