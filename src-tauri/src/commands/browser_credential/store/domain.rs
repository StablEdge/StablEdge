//! 保管箱域名规范化与匹配：写入（设置页 / `ask_user` 凭据卡 / 注册流程）与读取
//! （登录提示条 / agent `login`）共用同一套规则，避免「卡片显示已保存、登录却查不到」。
//!
//! - 规范化：去空白、小写、去 `scheme://`、去 `user@`、截断路径 / 查询 / 片段、去首尾 `.`；
//!   端口保留。
//! - 匹配：同站点 = 去掉端口与开头 `www.` 后主机名相同，且端口相同或任一侧未写端口。
//!   `www.a.com` 与 `a.com` 属于同一注册方，可互通；其他子域（`login.a.com`）仍不互通，
//!   避免跨子域误填。结果按「规范化后完全相同」优先，其余同站点条目随后，各自保持
//!   原有的更新时间倒序。

use super::BrowserCredentialSummary;

/// 把用户 / 模型给出的站点（可能带 scheme、路径、端口）规范化成 `host[:port]`。
pub fn normalize_credential_domain(raw: &str) -> String {
    let lowered = raw.trim().to_lowercase();
    let without_scheme = match lowered.find("://") {
        Some(index) => &lowered[index + 3..],
        None => lowered.as_str(),
    };
    let authority = without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    host_port.trim().trim_matches('.').to_string()
}

fn split_port(host_port: &str) -> (&str, Option<&str>) {
    match host_port.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => {
            (host.trim_end_matches('.'), Some(port))
        }
        _ => (host_port, None),
    }
}

fn site_key(host: &str) -> &str {
    host.strip_prefix("www.").unwrap_or(host)
}

/// 两个已规范化的域名是否视为同一站点（见模块文档）。
pub fn same_site(stored: &str, wanted: &str) -> bool {
    let (stored_host, stored_port) = split_port(stored);
    let (wanted_host, wanted_port) = split_port(wanted);
    if stored_host.is_empty() || site_key(stored_host) != site_key(wanted_host) {
        return false;
    }
    match (stored_port, wanted_port) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

/// 从某 owner 的全部条目（已按更新时间倒序）里挑出与 `domain` 同站点的条目。
/// 旧版本未规范化落库的条目（如 `https://a.com/login`）读取时同样规范化后比较。
pub fn rank_matches(
    rows: Vec<BrowserCredentialSummary>,
    domain: &str,
) -> Vec<BrowserCredentialSummary> {
    let wanted = normalize_credential_domain(domain);
    if wanted.is_empty() {
        return Vec::new();
    }
    let (exact, related): (Vec<_>, Vec<_>) = rows
        .into_iter()
        .filter(|row| same_site(&normalize_credential_domain(&row.domain), &wanted))
        .partition(|row| normalize_credential_domain(&row.domain) == wanted);
    exact.into_iter().chain(related).collect()
}

#[cfg(test)]
mod tests {
    use super::super::{Vault, OWNER_AGENT, OWNER_USER};
    use super::*;

    #[test]
    fn normalizes_urls_and_noise() {
        let cases = [
            (" Example.COM ", "example.com"),
            ("https://www.Example.com/login?next=/", "www.example.com"),
            ("http://user@example.com:8080/a", "example.com:8080"),
            (".example.com.", "example.com"),
            ("example.com#frag", "example.com"),
            ("", ""),
        ];
        for (raw, expected) in cases {
            assert_eq!(normalize_credential_domain(raw), expected, "raw={raw:?}");
        }
    }

    #[test]
    fn same_site_rules() {
        assert!(same_site("example.com", "www.example.com"));
        assert!(same_site("www.example.com", "example.com"));
        assert!(same_site("example.com", "example.com:8443"));
        assert!(!same_site("example.com:8080", "example.com:8443"));
        assert!(!same_site("login.example.com", "example.com"));
        assert!(!same_site("example.com", "evil-example.com"));
        assert!(!same_site("", "example.com"));
    }

    fn key() -> [u8; 32] {
        [9u8; 32]
    }

    #[test]
    fn card_saved_url_domain_is_found_by_login_host() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path(), &key()).unwrap();
        let saved = vault
            .upsert(
                None,
                "https://WWW.Example.com/login",
                "bot",
                "pw",
                OWNER_AGENT,
                true,
            )
            .unwrap();
        assert_eq!(saved.domain, "www.example.com");
        for lookup in ["www.example.com", "example.com", "Example.com:443"] {
            let hit = vault.secret_for_domain(lookup, OWNER_AGENT).unwrap();
            assert_eq!(
                hit.map(|s| s.username),
                Some("bot".into()),
                "lookup={lookup}"
            );
        }
        assert!(vault
            .secret_for_domain("login.example.com", OWNER_AGENT)
            .unwrap()
            .is_none());
        assert!(vault
            .find_for_domain("example.com", OWNER_USER)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn exact_match_ranks_before_www_variant_and_legacy_rows_match() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path(), &key()).unwrap();
        vault
            .upsert(None, "example.com", "exact", "pw1", OWNER_USER, true)
            .unwrap();
        vault
            .upsert(None, "www.example.com", "www", "pw2", OWNER_USER, true)
            .unwrap();
        let names: Vec<_> = vault
            .find_for_domain("example.com", OWNER_USER)
            .unwrap()
            .into_iter()
            .map(|row| row.username)
            .collect();
        assert_eq!(names, ["exact", "www"]);

        let legacy = vec![BrowserCredentialSummary {
            id: "old".into(),
            domain: "https://legacy.org/login".into(),
            username: "u".into(),
            owner: OWNER_USER.into(),
            verified: true,
            updated_at: 1,
        }];
        assert_eq!(rank_matches(legacy, "legacy.org").len(), 1);
    }
}
