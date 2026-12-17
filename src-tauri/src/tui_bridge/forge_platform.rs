//! 纯终端代码托管（方案 C 支10b）的桥方法：账号列表 / 断开、从本机命令行工具导入、命名空间、
//! 建仓、合并请求、CI 状态。常量在 `protocol::forge`。
//!
//! 命令体和图形版共用 `commands::forge_platform_core` / `commands::forge_onboard_core`，这里只做：
//!
//! 1. 精确认领方法名（`forge.account.add`、`forge.token.url` 仍归 `account_dispatch`，
//!    `forge.oauth.*` 仍归 `oauth`）；
//! 2. 算根边界：带 `root` 的方法照 `git.*` 的规则（支10a 的 `git::target`）；
//! 3. 写操作先核对账号作用域：要联网的（建仓、建合并请求、导入的读令牌与校验）不持锁，写 Keyring
//!    时才拿账号写锁；断开账号与经明文 http 导入要 `confirm: true`；
//! 4. 错误：`FORGE_*` 码原样回，文案由桥重新生成（`forge_token::forge_failed`），不带令牌。

use std::path::Path;

use serde_json::{json, Value};

use super::forge_token::{account_view, forge_failed};
use super::git::{parsed_opt, target, text};
use super::manage::{check_scope, require_confirm, to_json, unsupported, write_guard};
use super::protocol::forge::{capabilities as caps, codes, fields, keys, methods};
use super::protocol::{optional_str, required_str, BridgeError, BridgeResult};
use super::text::localized;
use crate::commands::forge_onboard_core::{self as onboard, params as import_params};
use crate::commands::forge_platform_core::{self as core, RepoCreateRequest};
use crate::forge::token_pages::{default_host, parse_platform};
use crate::forge::types::{ForgeAccountInfo, ForgeError, ForgeResult};
use crate::forge::workflow::MergeRequestInput;
use crate::state::AppState;

/// 作用域守卫日志里的操作名。
const OP_REMOVE: &str = "tui.forge.account.remove";
const OP_IMPORT: &str = "tui.forge.onboard.cli_import";
const OP_PLATFORM_WRITE: &str = "tui.forge.platform.write";

pub(super) fn handles(method: &str) -> bool {
    methods::ALL.contains(&method)
}

/// 本族在 `hello.host.capabilities` 里声明的能力串（两种宿主都列）。
pub(super) fn capabilities() -> [&'static str; 3] {
    caps::ALL
}

/// 分派前的纯校验（不碰宿主状态）：断开账号没带 `confirm: true`、导入的工具或参数不对、
/// 经明文 http 导入没带确认时直接回错，什么都不做。
pub(super) fn precheck(method: &str, params: &Value) -> Result<(), BridgeError> {
    match method {
        methods::ACCOUNT_REMOVE => require_confirm(params),
        methods::ONBOARD_CLI_IMPORT => import_options(params).map(|_| ()),
        _ => Ok(()),
    }
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    precheck(method, params)?;
    let state = crate::host::app_state();
    match method {
        methods::ACCOUNT_LIST => account_list(state),
        methods::ACCOUNT_REMOVE => account_remove(state, params).await,
        methods::ONBOARD_IMPORTERS => Ok(importers()),
        methods::ONBOARD_CLI_IMPORT => cli_import(state, params).await,
        methods::NAMESPACES => namespaces(state, params).await,
        methods::REPO_CREATE => repo_create(state, params).await,
        methods::MERGE_REQUEST_FIND => merge_request_find(state, params).await,
        methods::MERGE_REQUEST_CREATE => merge_request_create(state, params).await,
        methods::CI_STATUS => ci_status(state, params).await,
        other => Err(unsupported(other)),
    }
}

/// 账号的桥上形状：`forge.account.add` 同形，另带失效与核对状态。
fn account_json(info: &ForgeAccountInfo) -> Value {
    let mut view = account_view(info);
    if let Value::Object(map) = &mut view {
        map.insert(
            fields::REAUTH_REQUIRED.to_owned(),
            Value::Bool(info.reauth_required),
        );
        map.insert(
            fields::CLI_CHECK_ISSUE.to_owned(),
            serde_json::to_value(info.cli_check_issue).unwrap_or(Value::Null),
        );
    }
    view
}

fn accounts_reply(result: ForgeResult<Vec<ForgeAccountInfo>>) -> BridgeResult {
    let accounts = result.map_err(|e| forge_failed(&e))?;
    let list: Vec<Value> = accounts.iter().map(account_json).collect();
    Ok(json!({ fields::ACCOUNTS: list }))
}

/// 平台联动的 DTO 原样转 JSON（同图形版 IPC）。
fn forge_reply<T: serde::Serialize>(result: ForgeResult<T>) -> BridgeResult {
    result.map(|v| to_json(&v)).map_err(|e| forge_failed(&e))
}

fn account_list(state: &AppState) -> BridgeResult {
    accounts_reply(core::accounts(state))
}

async fn account_remove(state: &AppState, params: &Value) -> BridgeResult {
    let key = required_str(params, fields::KEY)?;
    let _guard = write_guard(state, OP_REMOVE).await?;
    let reply = accounts_reply(core::remove_account(state, key));
    if reply.is_ok() {
        tracing::info!(target: super::LOG_TARGET, "tui forge account removed");
    }
    reply
}

/// 可导入的工具清单（数据表原样列出，显示名不翻译）。
fn importers() -> Value {
    let list: Vec<Value> = onboard::IMPORTERS
        .iter()
        .map(|i| {
            json!({
                fields::PLATFORM: i.platform.as_str(),
                fields::DISPLAY_NAME: i.display_name,
                fields::PROGRAM: i.program,
                fields::PARAMS: i.params,
                fields::DEFAULT_HOST: default_host(i.platform),
            })
        })
        .collect();
    json!({ fields::IMPORTERS: list })
}

fn import_unsupported(platform: &str) -> BridgeError {
    localized(
        codes::FORGE_IMPORT_UNSUPPORTED,
        keys::IMPORT_UNSUPPORTED,
        &[("platform", platform)],
    )
}

/// 导入失败：码原样回；工具本身的失败另带归类 `reason` 与工具显示名 `display_name`。
fn import_failed(importer: &onboard::CliImporter, error: &ForgeError) -> BridgeError {
    let failed = forge_failed(error);
    match importer.failure_reason(error.code) {
        Some(reason) => failed
            .with_field(fields::REASON, reason)
            .with_field(fields::DISPLAY_NAME, importer.display_name),
        None => failed,
    }
}

fn bool_param(params: &Value, name: &str) -> bool {
    params.get(name).and_then(Value::as_bool) == Some(true)
}

/// 导入请求核对后的选项。
struct ImportOptions {
    importer: &'static onboard::CliImporter,
    host: String,
    reference: bool,
    insecure: bool,
}

/// 按数据表核对工具与参数；经明文 http 导入要 `confirm: true`（终端里二次确认）。
fn import_options(params: &Value) -> Result<ImportOptions, BridgeError> {
    let raw = required_str(params, fields::PLATFORM)?;
    let importer = parse_platform(raw)
        .and_then(onboard::importer)
        .ok_or_else(|| import_unsupported(raw))?;
    let reference = bool_param(params, import_params::REFERENCE);
    let insecure = bool_param(params, import_params::ALLOW_INSECURE_HTTP);
    if (reference && !importer.accepts(import_params::REFERENCE))
        || (insecure && !importer.accepts(import_params::ALLOW_INSECURE_HTTP))
    {
        return Err(import_unsupported(raw));
    }
    if insecure {
        require_confirm(params)?;
    }
    let host = optional_str(params, import_params::HOST)
        .unwrap_or(default_host(importer.platform))
        .to_owned();
    Ok(ImportOptions {
        importer,
        host,
        reference,
        insecure,
    })
}

/// 参数已在 [`precheck`] 核对；先读令牌校验（不持锁），最后在账号写锁下保存。
async fn cli_import(state: &AppState, params: &Value) -> BridgeResult {
    let ImportOptions {
        importer,
        host,
        reference,
        insecure,
    } = import_options(params)?;
    check_scope(state, OP_IMPORT)?;
    let request = onboard::ImportRequest {
        host: &host,
        reference,
        allow_insecure_http: insecure,
    };
    let prepared = onboard::prepare(state, importer, request)
        .await
        .map_err(|e| import_failed(importer, &e))?;
    let _guard = write_guard(state, OP_IMPORT).await?;
    let account = onboard::save(prepared).map_err(|e| forge_failed(&e))?;
    tracing::info!(target: super::LOG_TARGET, platform = importer.platform.as_str(), host = %account.host, "tui forge account imported");
    Ok(json!({ fields::ACCOUNT: account_json(&account) }))
}

async fn namespaces(state: &AppState, params: &Value) -> BridgeResult {
    let account = optional_str(params, fields::ACCOUNT);
    let result = if optional_str(params, fields::ROOT).is_some() {
        let target = target(state, params).await?;
        core::namespaces(state, Some(Path::new(&target.root)), account, &target.roots).await
    } else {
        core::namespaces(state, None, account, &[]).await
    };
    let list = result.map_err(|e| forge_failed(&e))?;
    Ok(json!({ fields::NAMESPACES: to_json(&list) }))
}

async fn repo_create(state: &AppState, params: &Value) -> BridgeResult {
    let request = RepoCreateRequest {
        account: text(params, fields::ACCOUNT)?,
        namespace: optional_str(params, fields::NAMESPACE).map(str::to_owned),
        name: text(params, fields::NAME)?,
        visibility: parsed_opt(params, fields::VISIBILITY)?,
        protocol: parsed_opt(params, fields::PROTOCOL)?,
        use_existing: bool_param(params, fields::USE_EXISTING),
    };
    check_scope(state, OP_PLATFORM_WRITE)?;
    let target = target(state, params).await?;
    forge_reply(core::repo_create(state, Path::new(&target.root), &request, &target.roots).await)
}

async fn merge_request_find(state: &AppState, params: &Value) -> BridgeResult {
    let source = required_str(params, fields::SOURCE)?;
    let target = target(state, params).await?;
    let found = core::merge_request_find(state, Path::new(&target.root), source, &target.roots)
        .await
        .map_err(|e| forge_failed(&e))?;
    Ok(json!({ fields::MERGE_REQUEST: to_json(&found) }))
}

async fn merge_request_create(state: &AppState, params: &Value) -> BridgeResult {
    let source = required_str(params, fields::SOURCE)?;
    let title = required_str(params, fields::TITLE)?;
    let input = MergeRequestInput {
        source,
        target: optional_str(params, fields::TARGET),
        title,
        body: optional_str(params, fields::BODY).unwrap_or_default(),
        draft: bool_param(params, fields::DRAFT),
    };
    check_scope(state, OP_PLATFORM_WRITE)?;
    let target = target(state, params).await?;
    forge_reply(
        core::merge_request_create(state, Path::new(&target.root), input, &target.roots).await,
    )
}

async fn ci_status(state: &AppState, params: &Value) -> BridgeResult {
    let commit = required_str(params, fields::COMMIT)?;
    let target = target(state, params).await?;
    forge_reply(core::ci_status(state, Path::new(&target.root), commit, &target.roots).await)
}

#[cfg(test)]
#[path = "forge_platform_tests.rs"]
mod tests;
