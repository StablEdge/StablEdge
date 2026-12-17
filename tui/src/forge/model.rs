//! `/forge` 的应答解析：账号、可导入的工具、导入失败的归类（纯函数，单测覆盖）。

use serde_json::Value;

use crate::protocol::forge::fields;

/// 一个已连接的账号（桥上的账号对象，不含令牌）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Account {
    pub key: String,
    pub platform: String,
    pub host: String,
    pub login: String,
    pub token_mask: String,
    pub missing_scopes: Vec<String>,
    pub reauth_required: bool,
    pub cli_check_issue: bool,
}

pub(super) fn text(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| s.as_str().map(str::to_owned))
        .collect()
}

impl Account {
    pub fn parse(v: &Value) -> Option<Self> {
        let key = text(v, fields::KEY);
        (!key.is_empty()).then(|| Self {
            key,
            platform: text(v, fields::PLATFORM),
            host: text(v, fields::HOST),
            login: text(v, fields::LOGIN),
            token_mask: text(v, fields::TOKEN_MASK),
            missing_scopes: strings(&v[fields::MISSING_SCOPES]),
            reauth_required: v[fields::REAUTH_REQUIRED].as_bool() == Some(true),
            cli_check_issue: !v[fields::CLI_CHECK_ISSUE].is_null(),
        })
    }
}

/// `{accounts: [..]}` → 账号列表；没有 key 的项丢掉。
pub fn parse_accounts(reply: &Value) -> Vec<Account> {
    reply[fields::ACCOUNTS]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Account::parse)
        .collect()
}

/// 按「序号（从 1 数）/ 账号键 / 账号名（唯一时）」挑一个账号。
pub fn pick<'a>(accounts: &'a [Account], which: &str) -> Option<&'a Account> {
    if let Ok(n) = which.parse::<usize>() {
        return n.checked_sub(1).and_then(|i| accounts.get(i));
    }
    if let Some(hit) = accounts.iter().find(|a| a.key == which) {
        return Some(hit);
    }
    let mut hits = accounts.iter().filter(|a| a.login == which);
    let first = hits.next()?;
    hits.next().is_none().then_some(first)
}

/// 本机可导入登录的工具（`forge.onboard.importers` 的一项；显示名是产品名，不翻译）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Importer {
    pub platform: String,
    pub display_name: String,
    pub program: String,
    pub params: Vec<String>,
    pub default_host: String,
}

pub fn parse_importers(reply: &Value) -> Vec<Importer> {
    reply[fields::IMPORTERS]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| Importer {
            platform: text(v, fields::PLATFORM),
            display_name: text(v, fields::DISPLAY_NAME),
            program: text(v, fields::PROGRAM),
            params: strings(&v[fields::PARAMS]),
            default_host: text(v, fields::DEFAULT_HOST),
        })
        .filter(|i| !i.platform.is_empty())
        .collect()
}

/// 导入失败的归类（错误对象的 `reason`）→ 文案键；不是工具本身的失败为 `None`（照常显示）。
pub fn import_error_key(reason: &str) -> Option<&'static str> {
    const KEYS: [(&str, &str); 4] = [
        ("not_installed", "tui:forge.onboard.cliImport.notInstalled"),
        ("not_logged_in", "tui:forge.onboard.cliImport.notLoggedIn"),
        ("tool_failed", "tui:forge.onboard.cliImport.toolFailed"),
        (
            "token_expiring",
            "tui:forge.onboard.cliImport.tokenExpiring",
        ),
    ];
    KEYS.iter().find(|(r, _)| *r == reason).map(|(_, key)| *key)
}
