//! 密码保管箱：`browser_credential_*` 命令 + 定向自动填充。
//!
//! 设计取舍（详见本轮 review log）：
//!
//! - **V1 只做"检测 + 填充"，不做"自动抓取新密码"**：账号密码由用户在保管箱
//!   里手动录入 / 编辑（[`browser_credential_upsert`] 每次都要求完整
//!   `username` + `password`，不支持只改用户名保留旧密码——避免设计"局部更新
//!   但不解密回显旧密码"的怪异语义）。
//! - **加密**：AES-256-GCM，主密钥经 `security::keyring::ApiKeyStore::
//!   get_or_create_browser_vault_key` 存 OS keyring，SQLite 只落
//!   `nonce (12B) || ciphertext`（base64）。[`browser_credential_list`] **不**
//!   返回密码（哪怕密文），前端列表页只展示 `domain` / `username`。
//! - **自动填充**：[`browser_credential_autofill`] 在 Rust 侧解密后直接拼进
//!   `eval` 脚本注入目标标签的子 WebView——明文密码不经过前端 React 渲染层
//!   的 JS 运行时，只在 Rust 进程内存与目标子 WebView 内瞬时存在。
//! - **owner 隔离**（schema v2）：`user`（本命令族默认）与 `agent`（agent 浏览器
//!   自有账号，见 `agent_browser::service::login`）共用同一张表、同一主密钥，但
//!   列表 / 匹配 / 填充都按 owner 过滤，互不可见。存储层在 [`store`]，填充脚本在
//!   [`autofill_script`]，两者同时被 WebView2 与 Edge CDP 两路复用。
//! - **检测**：登录表单检测信号见 `commands::browser_login_detect`
//!   （独立文件，通过伪 scheme 上报，不在本文件重复实现）。

pub mod autofill_script;
pub mod crypto;
pub mod store;

pub use autofill_script::autofill_script;
pub use store::{BrowserCredentialSummary, Vault};

use crate::commands::browser_credential_core as vault_core;
use crate::commands::error::{CommandResult, SerializableError};
use crate::settings_core::SettingsInitiator;
use crate::state::{AccountScopeToken, AppState};
use store::StoreError;
#[cfg(feature = "gui")]
use tauri::{AppHandle, Manager, State};
use zeroize::Zeroizing;

pub mod codes {
    pub const DB_OPEN_FAILED: &str = "BROWSER_CREDENTIAL_DB_OPEN_FAILED";
    pub const SCHEMA_MIGRATION_FAILED: &str = "BROWSER_CREDENTIAL_SCHEMA_MIGRATION_FAILED";
    pub const QUERY_FAILED: &str = "BROWSER_CREDENTIAL_QUERY_FAILED";
    pub const WRITE_FAILED: &str = "BROWSER_CREDENTIAL_WRITE_FAILED";
    pub const NOT_FOUND: &str = "BROWSER_CREDENTIAL_NOT_FOUND";
    pub const CRYPTO_FAILED: &str = "BROWSER_CREDENTIAL_CRYPTO_FAILED";
    pub const AUTOFILL_FAILED: &str = "BROWSER_CREDENTIAL_AUTOFILL_FAILED";
}

pub(crate) fn map_store_error(err: StoreError) -> SerializableError {
    let message = err.to_string();
    match err {
        StoreError::DbOpen(_) => SerializableError::retryable(codes::DB_OPEN_FAILED, message),
        StoreError::Migration(_) => SerializableError::new(codes::SCHEMA_MIGRATION_FAILED, message),
        StoreError::Query(_) => SerializableError::new(codes::QUERY_FAILED, message),
        StoreError::Write(_) => SerializableError::new(codes::WRITE_FAILED, message),
        StoreError::NotFound => SerializableError::new(codes::NOT_FOUND, message),
        StoreError::Crypto(_) => SerializableError::new(codes::CRYPTO_FAILED, message),
        StoreError::Validation(_) => SerializableError::validation(message),
    }
}

/// 用 `AppState` 的 keyring 主密钥打开保管箱。
pub fn open_vault(state: &AppState) -> CommandResult<Vault> {
    let scope = state.account_scope_snapshot();
    let (key_id, key, legacy_key) = state
        .keyring
        .get_or_create_scoped_browser_vault_key(&scope)
        .map_err(|e| {
            SerializableError::new(codes::CRYPTO_FAILED, format!("读取保管箱主密钥失败: {e}"))
        })?;
    let vault = Vault::open_with_rekey(&scope.user_root, &key_id, &key, legacy_key.as_ref())
        .map_err(map_store_error)?;
    if legacy_key.is_some() {
        let registry = crate::security::credential_registry::CredentialRegistry::for_scope(&scope)
            .map_err(|error| {
                SerializableError::new(
                    codes::CRYPTO_FAILED,
                    format!("登记保管箱密钥迁移失败: {error}"),
                )
            })?;
        let locator = crate::security::credential_registry::CredentialLocator::for_scope(
            &scope,
            crate::security::credential_registry::CredentialKind::BrowserVault,
            "default",
            "master",
        )
        .map_err(|error| {
            SerializableError::new(codes::CRYPTO_FAILED, format!("保管箱作用域无效: {error}"))
        })?;
        registry
            .mark_delete_pending(
                &locator,
                crate::security::keyring::ApiKeyStore::BROWSER_VAULT_KEY_ENTRY,
                crate::security::credential_registry::LEGACY_KEY_GC_MIN_VERSION,
            )
            .map_err(|error| {
                SerializableError::new(
                    codes::CRYPTO_FAILED,
                    format!("登记保管箱密钥迁移失败: {error}"),
                )
            })?;
    }
    Ok(vault)
}

/// 列出保管箱条目（不含密码），按更新时间倒序。`owner` 缺省为 `user`；设置页
/// agent 账号列表传 `agent`。业务在 [`vault_core`]（终端桥同用）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn browser_credential_list(
    state: State<'_, AppState>,
    owner: Option<String>,
) -> CommandResult<Vec<BrowserCredentialSummary>> {
    let owner = vault_core::owner(owner.as_deref())?;
    vault_core::list(&state, owner)
}

/// 新增或更新一条保管箱记录。`id` 为空串时创建新记录（id 由宿主生成 uuid），
/// 非空则整条覆盖更新（含密码——不支持"只改用户名保留旧密码"）。`owner` 缺省
/// `user`；`ask_user` 凭据卡为 agent 录入时传 `agent`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn browser_credential_upsert(
    state: State<'_, AppState>,
    id: Option<String>,
    domain: String,
    username: String,
    password: String,
    owner: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<BrowserCredentialSummary> {
    let password = Zeroizing::new(password);
    let input = vault_core::UpsertInput {
        id: id.as_deref(),
        domain: &domain,
        username: &username,
        password: &password,
        owner: vault_core::owner(owner.as_deref())?,
        owner_check: vault_core::OwnerCheck::Trust,
    };
    vault_core::upsert(&state, &scope_token, input, SettingsInitiator::Desktop).await
}

/// 手机（`mobile::secret_input_exec`）与终端（`tui_bridge::secret_cards_exec`）填写的账号密码卡：与桌面卡片
/// 同样以 `owner=agent` 新建一条记录，作用域校验与 [`browser_credential_upsert`] 相同。`initiator` 只进
/// `settings_changed`：手机卡片经图形版宿主写入，记 `Desktop`；终端卡片记 `Terminal`。
pub(crate) async fn upsert_for_agent(
    state: &AppState,
    domain: &str,
    username: &str,
    password: &str,
    scope_token: &AccountScopeToken,
    initiator: SettingsInitiator,
) -> CommandResult<()> {
    let password = Zeroizing::new(password.to_owned());
    let input = vault_core::UpsertInput {
        id: None,
        domain,
        username,
        password: &password,
        owner: store::OWNER_AGENT,
        owner_check: vault_core::OwnerCheck::Trust,
    };
    vault_core::upsert(state, scope_token, input, initiator).await?;
    Ok(())
}

/// 删除一条保管箱记录（不按 owner 过滤：设置页的 agent 账号列表也用它）。没有这条回
/// `BROWSER_CREDENTIAL_NOT_FOUND`（同改造前）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn browser_credential_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    if vault_core::delete(&state, &scope_token, None, &id, SettingsInitiator::Desktop).await? {
        Ok(())
    } else {
        Err(map_store_error(StoreError::NotFound))
    }
}

/// 按域名查找匹配的保管箱条目（不含密码），供登录表单检测后"使用已保存账号
/// 登录"提示条使用。`www.a.com` 与 `a.com` 视为同站点（规则见 `store::domain`），
/// 其他子域仍不互通，避免跨子域误填的安全隐患；用户可在保管箱手动分别录入。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub fn browser_credential_find_for_domain(
    state: State<'_, AppState>,
    domain: String,
    owner: Option<String>,
) -> CommandResult<Vec<BrowserCredentialSummary>> {
    let owner = vault_core::owner(owner.as_deref())?;
    open_vault(&state)?
        .find_for_domain(&domain, owner)
        .map_err(map_store_error)
}

/// 把指定保管箱条目的账号密码定向填充进目标浏览器标签的登录表单。
///
/// 解密只发生在本函数调用栈内：取出明文 → 拼进一次性 `eval` 脚本字符串 →
/// 立即注入目标子 WebView → 函数返回后 Rust 侧不再持有明文引用。脚本本身
/// 只做"找到可见的用户名 / 密码输入框并回填 + 派发 input/change 事件"，不做
/// 自动提交（提交与否由用户在页面上点击，避免误登录）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn browser_credential_autofill(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    credential_id: String,
) -> CommandResult<bool> {
    const OP: &str = "browser_credential_autofill";
    let _scope_guard = state.account_scope_write_lock.read().await;
    let secret = open_vault(&state)?
        .secret(&credential_id)
        .map_err(map_store_error)?;

    let label = state.browser_tab_label(&tab_id).ok_or_else(|| {
        SerializableError::new(codes::AUTOFILL_FAILED, "account scope is switching")
    })?;
    let Some(webview) = app.get_webview(&label) else {
        // WebView 已不存在（标签被回收）：视为填充失败但非异常，返回 false
        // 而不是报错，前端据此静默隐藏提示条即可。
        return Ok(false);
    };
    let script = autofill_script(&secret.username, &secret.password);
    webview
        .eval(script)
        .map_err(|e| SerializableError::new(codes::AUTOFILL_FAILED, format!("{OP}: {e}")))?;
    tracing::info!(
        target: "stabledge::browser_credential",
        op = OP, tab_id = tab_id.as_str(),
        "autofilled login form (credentials not logged)"
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_lock_values() {
        assert_eq!(codes::DB_OPEN_FAILED, "BROWSER_CREDENTIAL_DB_OPEN_FAILED");
        assert_eq!(codes::CRYPTO_FAILED, "BROWSER_CREDENTIAL_CRYPTO_FAILED");
        assert_eq!(codes::AUTOFILL_FAILED, "BROWSER_CREDENTIAL_AUTOFILL_FAILED");
    }

    #[test]
    fn credential_db_migration_creates_expected_table() {
        let dir = tempfile::tempdir().unwrap();
        let conn = rusqlite::Connection::open(dir.path().join("browser_credentials.db")).unwrap();
        store::migrate(&conn).unwrap();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='browser_credentials'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn store_errors_map_to_stable_codes() {
        assert_eq!(map_store_error(StoreError::NotFound).code, codes::NOT_FOUND);
        assert_eq!(
            map_store_error(StoreError::Crypto("x".into())).code,
            codes::CRYPTO_FAILED
        );
    }
}
