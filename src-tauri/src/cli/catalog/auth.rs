//! 登录状态（§2.4 状态展示）：跑条目的只读状态命令判断是否已登录，结果只放宿主内存（重启后重新查），
//! 状态或账号变化时广播 `cli_auth_changed`（payload 即 [`CliAuthStatus`]）。
//!
//! 判定顺序：远程 MCP → `unknown`（TODO(2025-11-26, P2b)：改由 MCP OAuth 连接状态给出）；
//! 登记表里没有这个 CLI 或没装上 → `not_installed`；版本不在支持范围 → `unsupported_version`；
//! 登录进行中 → `logging_in`（不跑状态命令，免得把进行中的状态冲掉）；否则跑状态命令。

use super::super::codes::CliResult;
use super::super::detect;
use super::super::events;
use super::super::store;
use super::super::types::CliToolStatus;
use super::constants::{ACCOUNT_LABEL_MAX_CHARS, AUTH_STATUS_TIMEOUT_SECS};
use super::exec;
use super::register;
use super::types::{
    AuthStatusSpec, AuthSuccess, CatalogItem, CliAuthState, CliAuthStatus, CliCatalogEntry,
};
use super::version;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

static STATUSES: LazyLock<Mutex<HashMap<String, CliAuthStatus>>> = LazyLock::new(Mutex::default);
static LOGINS: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn status(
    catalog_id: &str,
    state: CliAuthState,
    account_label: Option<String>,
) -> CliAuthStatus {
    CliAuthStatus {
        catalog_id: catalog_id.to_owned(),
        state,
        account_label,
        checked_at: now_ms(),
    }
}

fn label(value: Option<&serde_json::Value>) -> Option<String> {
    let text = value?.as_str()?.trim();
    (!text.is_empty()).then(|| text.chars().take(ACCOUNT_LABEL_MAX_CHARS).collect())
}

/// 状态命令输出 → 登录态 + 账号显示名（纯函数）。
///
/// - `exit_code`：退出码 0 = 已登录，否则未登录；不取账号（TODO(2025-11-26, P0)：核实 glab 输出后再取）；
/// - `json_pointer`：stdout 是 JSON 且指针处等于期望值 = 已登录，是 JSON 但不等 = 未登录，
///   不是 JSON（崩溃、旧版本、被代理改写）= 看不懂。
pub fn parse_status(
    spec: &AuthStatusSpec,
    exit_code: i32,
    stdout: &str,
) -> (CliAuthState, Option<String>) {
    match &spec.success {
        AuthSuccess::ExitCode if exit_code == 0 => (CliAuthState::LoggedIn, None),
        AuthSuccess::ExitCode => (CliAuthState::LoggedOut, None),
        AuthSuccess::JsonPointer { pointer, equals } => {
            let Ok(json) = serde_json::from_str::<serde_json::Value>(stdout.trim()) else {
                return (CliAuthState::Unknown, None);
            };
            if json.pointer(pointer) != Some(equals) {
                return (CliAuthState::LoggedOut, None);
            }
            let account = spec
                .account_pointer
                .as_deref()
                .and_then(|p| label(json.pointer(p)));
            (CliAuthState::LoggedIn, account)
        }
    }
}

/// 记下新状态；状态或账号变了才调 `emit`（只是检测时间变了不广播）。返回记下的状态。
pub fn record(next: CliAuthStatus, emit: impl Fn(CliAuthStatus)) -> CliAuthStatus {
    let changed = {
        let mut statuses = STATUSES.lock().unwrap_or_else(|poison| poison.into_inner());
        let previous = statuses.insert(next.catalog_id.clone(), next.clone());
        previous.is_none_or(|prev| {
            (prev.state, &prev.account_label) != (next.state, &next.account_label)
        })
    };
    if changed {
        emit(next.clone());
    }
    next
}

pub fn current(catalog_id: &str) -> Option<CliAuthStatus> {
    let statuses = STATUSES.lock().unwrap_or_else(|poison| poison.into_inner());
    statuses.get(catalog_id).cloned()
}

/// 占住登录流程；已有一个在跑时返回 false。
pub fn begin_login(catalog_id: &str) -> bool {
    let mut logins = LOGINS.lock().unwrap_or_else(|poison| poison.into_inner());
    logins.insert(catalog_id.to_owned())
}

pub fn end_login(catalog_id: &str) {
    let mut logins = LOGINS.lock().unwrap_or_else(|poison| poison.into_inner());
    logins.remove(catalog_id);
}

fn logging_in(catalog_id: &str) -> bool {
    let logins = LOGINS.lock().unwrap_or_else(|poison| poison.into_inner());
    logins.contains(catalog_id)
}

/// 本机可执行的目录 CLI：登记了、装上了、版本受支持时给出路径，否则给出对应的登录态。
pub fn ready(
    user_root: &Path,
    entry: &CliCatalogEntry,
) -> CliResult<Result<PathBuf, CliAuthState>> {
    let entries = store::load(user_root)?;
    let Some(tool) = register::bound(&entries, entry) else {
        return Ok(Err(CliAuthState::NotInstalled));
    };
    let path = tool
        .path
        .as_deref()
        .filter(|_| tool.status == CliToolStatus::Installed);
    let Some(path) = path else {
        return Ok(Err(CliAuthState::NotInstalled));
    };
    if !version::is_supported(tool.version.as_deref(), &entry.supported) {
        return Ok(Err(CliAuthState::UnsupportedVersion));
    }
    Ok(Ok(PathBuf::from(path)))
}

async fn probe(user_root: &Path, entry: &CliCatalogEntry, program: &Path) -> CliAuthStatus {
    let path_env = detect::search_path(user_root);
    let spec = &entry.auth_status;
    let cmd = exec::command(program, &spec.argv, entry, path_env.as_deref());
    match exec::run(cmd, AUTH_STATUS_TIMEOUT_SECS).await {
        Ok(out) => {
            let (state, account) = parse_status(spec, out.exit_code, &out.stdout);
            status(&entry.id, state, account)
        }
        Err(failure) => {
            tracing::warn!(catalog_id = %entry.id, error = %failure.0, "cli auth status failed");
            status(&entry.id, CliAuthState::Unknown, None)
        }
    }
}

/// 查一次登录状态并记下（变化时广播）。
pub async fn refresh(user_root: &Path, catalog_id: &str) -> CliResult<CliAuthStatus> {
    let entry: &CliCatalogEntry = match super::find(catalog_id)? {
        CatalogItem::Cli(entry) => entry,
        CatalogItem::RemoteMcp(_) => {
            return Ok(record(
                status(catalog_id, CliAuthState::Unknown, None),
                events::auth_changed,
            ));
        }
    };
    if logging_in(catalog_id) {
        let fallback = || status(catalog_id, CliAuthState::LoggingIn, None);
        return Ok(current(catalog_id).unwrap_or_else(fallback));
    }
    let next = match ready(user_root, entry)? {
        Ok(program) => probe(user_root, entry, &program).await,
        Err(state) => status(catalog_id, state, None),
    };
    Ok(record(next, events::auth_changed))
}
