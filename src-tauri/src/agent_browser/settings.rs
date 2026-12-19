//! agent 浏览器设置（真相源：`tap.db` 的 `tap_config` 键值表）。
//!
//! - [`LOGIN_MODE_KEY`]：登录态模式 `auto` / `ask` / `off`（默认 `auto`）。没有该键时
//!   回落旧布尔键 [`LOGIN_SHARING_KEY`]（`"1"` → `auto`，`"0"` → `off`），写入时两键同写，
//!   旧版本读到的仍是一致的开关。
//! - [`LOGIN_CHOICES_KEY`]：`ask` 模式下用户按站点做过的选择（JSON 对象，站点 → 来源）。
//!
//! 键名预留 `.<islandId>` 后缀位，隔离工作区落地时按岛覆盖。

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

/// 旧版登录态共享开关键（`"1"` / `"0"`）。
pub const LOGIN_SHARING_KEY: &str = "agent_browser.login_sharing";
/// 登录态模式键。
pub const LOGIN_MODE_KEY: &str = "agent_browser.login_mode";
/// `ask` 模式下按站点记住的选择。
pub const LOGIN_CHOICES_KEY: &str = "agent_browser.login_choices";
/// 「每个网站问一次」（[`LoginMode::Ask`]）这一档本机提不提供。Linux 首版不提供。单元测试里
/// 一律当作提供，好让逐站询问的逻辑在哪个系统上都照样被测到；不提供时的换算由带参数的
/// [`LoginMode::offered`] / [`LoginMode::or_off_unless_offered`] 单独测。
pub const PER_SITE_ASK_OFFERED: bool = cfg!(test) || !cfg!(target_os = "linux");

/// agent 浏览器怎样使用用户的登录态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum LoginMode {
    /// 自动沿用内嵌浏览器的登录态（Cookie 双向同步）。
    Auto,
    /// 每个站点第一次打开时询问用哪个登录态，按站点记住。
    Ask,
    /// 不使用用户登录态，agent 用独立身份。
    Off,
}

impl LoginMode {
    fn wire(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Ask => "ask",
            Self::Off => "off",
        }
    }

    /// 认 `auto` / `ask` / `off`（不分大小写、去两端空白）；终端桥 `agent_browser.settings.set` 也用它。
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "auto" => Some(Self::Auto),
            "ask" => Some(Self::Ask),
            "off" => Some(Self::Off),
            _ => None,
        }
    }

    /// 是否使用共享 profile（`auto` / `ask` 都可能带入用户 Cookie）。
    pub fn shares_profile(self) -> bool {
        self != Self::Off
    }

    /// 这一档能不能选；`per_site_ask` 是本机提不提供「询问」。
    pub fn offered(self, per_site_ask: bool) -> bool {
        per_site_ask || self != Self::Ask
    }

    /// 存着的档位本机不提供时按「不共享」执行：用户原本要的是逐站把关，不能悄悄变成全部共享。
    fn or_off_unless_offered(self, per_site_ask: bool) -> Self {
        if self.offered(per_site_ask) {
            self
        } else {
            Self::Off
        }
    }
}

/// 用户在某个站点上选的登录态来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SiteLoginChoice {
    /// 应用内嵌浏览器（WebView2）。
    Embedded,
    /// 本机安装的 Microsoft Edge（只读导入，不回写）。
    SystemEdge,
    /// 不带登录态访问。
    None,
}

impl SiteLoginChoice {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "embedded" => Some(Self::Embedded),
            "system_edge" => Some(Self::SystemEdge),
            "none" => Some(Self::None),
            _ => None,
        }
    }
}

/// 站点记忆的键：主机名小写并去掉 `www.`，让 `www.example.com` 与 `example.com` 共用一次选择。
pub fn site_key(host: &str) -> String {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    h.strip_prefix("www.").map(str::to_string).unwrap_or(h)
}

fn read_value(user_root: &Path, key: &str) -> Option<String> {
    let conn = crate::commands::tap_data::tap_conn(user_root).ok()?;
    conn.query_row(
        "SELECT value FROM tap_config WHERE key = ?1",
        rusqlite::params![key],
        |row| row.get::<_, String>(0),
    )
    .ok()
}

fn write_values(user_root: &Path, pairs: &[(&str, &str)]) -> Result<(), String> {
    let mut conn = crate::commands::tap_data::tap_conn(user_root).map_err(|e| e.message)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("write agent browser setting failed: {e}"))?;
    let now = chrono::Utc::now().timestamp_millis();
    for (key, value) in pairs {
        tx.execute(
            "INSERT OR REPLACE INTO tap_config (key, value, updated_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![key, value, now],
        )
        .map_err(|e| format!("write agent browser setting failed: {e}"))?;
    }
    tx.commit()
        .map_err(|e| format!("write agent browser setting failed: {e}"))
}

/// 读取登录态模式；读不到或值非法时回落旧开关，再回落默认 `auto`。存着的档位本机不提供时
/// 按「不共享」返回，存的值不改（换回提供它的机器照旧）。
pub fn read_login_mode(user_root: &Path) -> LoginMode {
    stored_login_mode(user_root).or_off_unless_offered(PER_SITE_ASK_OFFERED)
}

fn stored_login_mode(user_root: &Path) -> LoginMode {
    if let Some(mode) = read_value(user_root, LOGIN_MODE_KEY).and_then(|v| LoginMode::parse(&v)) {
        return mode;
    }
    match read_value(user_root, LOGIN_SHARING_KEY).and_then(|v| parse_flag(&v)) {
        Some(false) => LoginMode::Off,
        _ => LoginMode::Auto,
    }
}

/// 写入登录态模式（同步写旧开关）。
pub fn write_login_mode(user_root: &Path, mode: LoginMode) -> Result<(), String> {
    let legacy = if mode.shares_profile() { "1" } else { "0" };
    write_values(
        user_root,
        &[(LOGIN_MODE_KEY, mode.wire()), (LOGIN_SHARING_KEY, legacy)],
    )
}

/// 是否使用共享 profile（模式不是 `off`）。
pub fn read_login_sharing(user_root: &Path) -> bool {
    read_login_mode(user_root).shares_profile()
}

/// 读取 `ask` 模式下全部站点选择；没有或损坏时为空。
pub fn read_site_choices(user_root: &Path) -> BTreeMap<String, SiteLoginChoice> {
    read_value(user_root, LOGIN_CHOICES_KEY)
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

/// 某个主机已记住的选择。
pub fn site_choice(user_root: &Path, host: &str) -> Option<SiteLoginChoice> {
    read_site_choices(user_root).get(&site_key(host)).copied()
}

/// 记住某个主机的选择。
pub fn write_site_choice(
    user_root: &Path,
    host: &str,
    choice: SiteLoginChoice,
) -> Result<(), String> {
    let mut choices = read_site_choices(user_root);
    choices.insert(site_key(host), choice);
    let raw = serde_json::to_string(&choices).map_err(|e| e.to_string())?;
    write_values(user_root, &[(LOGIN_CHOICES_KEY, &raw)])
}

/// 清空全部站点选择（下次打开各站点会重新询问）。图形版设置页与终端桥 `agent_browser.login_choices.clear` 调用。
pub fn clear_site_choices(user_root: &Path) -> Result<(), String> {
    write_values(user_root, &[(LOGIN_CHOICES_KEY, "{}")])
}

/// 解析 `"1"/"0"/"true"/"false"`。
pub fn parse_flag(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "on" => Some(true),
        "0" | "false" | "off" => Some(false),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_flags() {
        assert_eq!(parse_flag("1"), Some(true));
        assert_eq!(parse_flag(" false "), Some(false));
        assert_eq!(parse_flag("maybe"), None);
    }

    #[test]
    fn login_mode_defaults_to_auto_and_round_trips() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(read_login_mode(tmp.path()), LoginMode::Auto);
        assert!(read_login_sharing(tmp.path()));
        for mode in [LoginMode::Ask, LoginMode::Off, LoginMode::Auto] {
            write_login_mode(tmp.path(), mode).unwrap();
            assert_eq!(read_login_mode(tmp.path()), mode);
        }
        write_login_mode(tmp.path(), LoginMode::Off).unwrap();
        assert!(!read_login_sharing(tmp.path()));
    }

    #[test]
    fn a_stored_ask_runs_as_off_where_asking_is_not_offered() {
        assert!(LoginMode::Ask.offered(true) && !LoginMode::Ask.offered(false));
        assert_eq!(LoginMode::Ask.or_off_unless_offered(true), LoginMode::Ask);
        assert_eq!(LoginMode::Ask.or_off_unless_offered(false), LoginMode::Off);
        for mode in [LoginMode::Auto, LoginMode::Off] {
            assert!(mode.offered(false));
            assert_eq!(mode.or_off_unless_offered(false), mode);
        }
    }

    #[test]
    fn legacy_switch_is_read_when_mode_key_is_absent() {
        let tmp = tempfile::tempdir().unwrap();
        write_values(tmp.path(), &[(LOGIN_SHARING_KEY, "0")]).unwrap();
        assert_eq!(read_login_mode(tmp.path()), LoginMode::Off);
        write_values(tmp.path(), &[(LOGIN_SHARING_KEY, "1")]).unwrap();
        assert_eq!(read_login_mode(tmp.path()), LoginMode::Auto);
    }

    #[test]
    fn sharing_is_default_on_and_explicit_off_is_kept() {
        // 新装（tap.db 里两个键都没有）与老用户值损坏时都是共享（auto）。
        let fresh = tempfile::tempdir().unwrap();
        assert_eq!(read_login_mode(fresh.path()), LoginMode::Auto);
        write_values(fresh.path(), &[(LOGIN_MODE_KEY, "garbage")]).unwrap();
        assert_eq!(read_login_mode(fresh.path()), LoginMode::Auto);
        // 用户显式选的 off 不被旧开关或默认值覆盖。
        let off = tempfile::tempdir().unwrap();
        write_values(
            off.path(),
            &[(LOGIN_MODE_KEY, "off"), (LOGIN_SHARING_KEY, "1")],
        )
        .unwrap();
        assert_eq!(read_login_mode(off.path()), LoginMode::Off);
    }

    #[test]
    fn writing_mode_keeps_legacy_switch_consistent() {
        let tmp = tempfile::tempdir().unwrap();
        write_login_mode(tmp.path(), LoginMode::Ask).unwrap();
        assert_eq!(
            read_value(tmp.path(), LOGIN_SHARING_KEY).as_deref(),
            Some("1")
        );
        write_login_mode(tmp.path(), LoginMode::Off).unwrap();
        assert_eq!(
            read_value(tmp.path(), LOGIN_SHARING_KEY).as_deref(),
            Some("0")
        );
    }

    #[test]
    fn site_choices_are_keyed_without_www_and_can_be_cleared() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(site_choice(tmp.path(), "example.com"), None);
        write_site_choice(tmp.path(), "WWW.Example.com", SiteLoginChoice::SystemEdge).unwrap();
        write_site_choice(tmp.path(), "other.org", SiteLoginChoice::None).unwrap();
        assert_eq!(
            site_choice(tmp.path(), "example.com"),
            Some(SiteLoginChoice::SystemEdge)
        );
        assert_eq!(read_site_choices(tmp.path()).len(), 2);
        clear_site_choices(tmp.path()).unwrap();
        assert!(read_site_choices(tmp.path()).is_empty());
    }
}
