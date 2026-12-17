//! 读到 0 条 Cookie 时说明里的来源说法：只给身份显示名，不给 WebView label 或任何路径。

use crate::agent_browser::cookies::CookieSource;
use crate::agent_browser::profile::DEFAULT_IDENTITY_ID;
use std::path::Path;

/// 读到 0 条时来源的说法：只给身份显示名（默认身份写「默认」，查不到名字写「自建身份」），
/// 不给 WebView label 或任何路径。
pub(in crate::agent_browser::service) fn source_name(
    used: Option<&CookieSource>,
    name_of: impl Fn(&str) -> Option<String>,
) -> String {
    let (place, profile) = match used {
        Some(CookieSource::Tab { profile, .. }) => ("内置浏览器的网页标签", profile.as_deref()),
        Some(CookieSource::Profile { data_dir }) => ("内置浏览器", Some(data_dir.as_path())),
        _ => ("内置浏览器", None),
    };
    match profile.and_then(Path::file_name).and_then(|n| n.to_str()) {
        None => place.to_string(),
        Some(DEFAULT_IDENTITY_ID) => format!("{place}（身份：默认）"),
        Some(id) => {
            let name = name_of(id).unwrap_or_else(|| "自建身份".to_string());
            format!("{place}（身份：{name}）")
        }
    }
}

/// 自建身份的显示名（tap.db `browser_identities`）；查不到返回 `None`。须在阻塞线程调用。
pub(super) fn identity_name(user_root: Option<&Path>, id: &str) -> Option<String> {
    let conn = crate::commands::tap_data::tap_conn(user_root?).ok()?;
    conn.query_row(
        "SELECT name FROM browser_identities WHERE id = ?1",
        rusqlite::params![id],
        |row| row.get::<_, String>(0),
    )
    .ok()
    .filter(|name| !name.trim().is_empty())
}
