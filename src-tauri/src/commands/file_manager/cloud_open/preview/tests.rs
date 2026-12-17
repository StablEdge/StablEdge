use super::constants::{
    CLOUD_PREVIEW_ORIGIN, MAX_PREVIEW_TOKENS, PREVIEW_IDLE_TTL, PREVIEW_TOKEN_HEX_LEN,
};
use super::protocol::token_of_path;
use super::tokens::TokenTable;
use super::*;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const UUID_A: &str = "0123456789abcdef0123456789abcdef";
const UUID_B: &str = "fedcba9876543210fedcba9876543210";
const PDF: &str = "application/pdf";
const MINUTE: Duration = Duration::from_secs(60);

fn user(name: &str) -> PathBuf {
    PathBuf::from("/users").join(name)
}

fn object_uuid(index: usize) -> String {
    format!("{index:032x}")
}

#[test]
fn issued_tokens_are_opaque_hex_and_resolve_to_the_file() {
    let mut table = TokenTable::default();
    let now = Instant::now();
    let path = PathBuf::from("/cache/a.pdf");
    let token = table.issue(&user("u1"), UUID_A, path.clone(), PDF, now);
    assert_eq!(token.len(), PREVIEW_TOKEN_HEX_LEN);
    assert_eq!(token_of_path(&format!("/{token}")), Some(token.as_str()));
    assert!(!token.contains(UUID_A), "token 不能带出对象 UUID");
    let target = table.resolve(&token, &user("u1"), now).expect("token 命中");
    assert_eq!(target.path, path);
    assert_eq!(target.media_type, PDF);
    assert!(table.resolve(&object_uuid(7), &user("u1"), now).is_none());
}

#[test]
fn reissuing_the_same_object_reuses_its_live_token() {
    let mut table = TokenTable::default();
    let now = Instant::now();
    let first = table.issue(&user("u1"), UUID_A, PathBuf::from("/c/v1.pdf"), PDF, now);
    let again = table.issue(
        &user("u1"),
        UUID_A,
        PathBuf::from("/c/v2.pdf"),
        PDF,
        now + MINUTE,
    );
    assert_eq!(first, again);
    assert_eq!(table.token_count(), 1);
    // 复用时换成新版本的文件。
    let target = table.resolve(&first, &user("u1"), now + MINUTE).unwrap();
    assert_eq!(target.path, PathBuf::from("/c/v2.pdf"));
    // 另一个对象拿新 token。
    let other = table.issue(
        &user("u1"),
        UUID_B,
        PathBuf::from("/c/b.mp4"),
        "video/mp4",
        now,
    );
    assert_ne!(first, other);
    assert_eq!(table.token_count(), 2);
}

#[test]
fn tokens_expire_after_idle_ttl_and_hits_extend_them() {
    let mut table = TokenTable::default();
    let t0 = Instant::now();
    let token = table.issue(&user("u1"), UUID_A, PathBuf::from("/c/a.pdf"), PDF, t0);
    let almost = t0 + PREVIEW_IDLE_TTL - MINUTE;
    assert!(table.resolve(&token, &user("u1"), almost).is_some());
    // 命中后续期：从 almost 起再算 TTL。
    let extended = almost + PREVIEW_IDLE_TTL - MINUTE;
    assert!(table.resolve(&token, &user("u1"), extended).is_some());
    assert!(table
        .resolve(&token, &user("u1"), extended + PREVIEW_IDLE_TTL)
        .is_none());
    assert_eq!(table.token_count(), 0, "过期项在读取时清掉");
}

#[test]
fn expired_tokens_are_not_reused() {
    let mut table = TokenTable::default();
    let t0 = Instant::now();
    let old = table.issue(&user("u1"), UUID_A, PathBuf::from("/c/a.pdf"), PDF, t0);
    let fresh = table.issue(
        &user("u1"),
        UUID_A,
        PathBuf::from("/c/a.pdf"),
        PDF,
        t0 + PREVIEW_IDLE_TTL,
    );
    assert_ne!(old, fresh);
    assert_eq!(table.token_count(), 1);
}

#[test]
fn table_keeps_at_most_max_tokens_and_drops_the_least_recent() {
    let mut table = TokenTable::default();
    let t0 = Instant::now();
    let tokens: Vec<String> = (0..MAX_PREVIEW_TOKENS)
        .map(|i| {
            let at = t0 + Duration::from_secs(i as u64);
            table.issue(
                &user("u1"),
                &object_uuid(i),
                PathBuf::from("/c/x.pdf"),
                PDF,
                at,
            )
        })
        .collect();
    let late = t0 + Duration::from_secs(MAX_PREVIEW_TOKENS as u64 + 1);
    // 第一个最旧，但刚被读过一次：最旧的变成第二个。
    assert!(table.resolve(&tokens[0], &user("u1"), late).is_some());
    let extra = table.issue(
        &user("u1"),
        &object_uuid(MAX_PREVIEW_TOKENS),
        PathBuf::from("/c/y.pdf"),
        PDF,
        late,
    );
    assert_eq!(table.token_count(), MAX_PREVIEW_TOKENS);
    assert!(table.resolve(&tokens[1], &user("u1"), late).is_none());
    assert!(table.resolve(&tokens[0], &user("u1"), late).is_some());
    assert!(table.resolve(&extra, &user("u1"), late).is_some());
}

#[test]
fn switching_accounts_invalidates_tokens() {
    let mut table = TokenTable::default();
    let now = Instant::now();
    let token = table.issue(&user("u1"), UUID_A, PathBuf::from("/c/a.pdf"), PDF, now);
    assert!(table.resolve(&token, &user("u2"), now).is_none());
    assert!(table.live_object_uuids(&user("u2"), now).is_empty());
    // 另一账号同一对象拿到自己的 token，互不复用。
    let other = table.issue(&user("u2"), UUID_A, PathBuf::from("/d/a.pdf"), PDF, now);
    assert_ne!(token, other);
    assert!(table.resolve(&other, &user("u1"), now).is_none());
}

#[test]
fn live_object_uuids_lists_only_unexpired_tokens_of_the_account() {
    let mut table = TokenTable::default();
    let t0 = Instant::now();
    table.issue(&user("u1"), UUID_A, PathBuf::from("/c/a.pdf"), PDF, t0);
    table.issue(
        &user("u1"),
        UUID_B,
        PathBuf::from("/c/b.pdf"),
        PDF,
        t0 + MINUTE,
    );
    table.issue(
        &user("u2"),
        &object_uuid(1),
        PathBuf::from("/d/c.pdf"),
        PDF,
        t0,
    );
    let mut live = table.live_object_uuids(&user("u1"), t0 + MINUTE);
    live.sort();
    assert_eq!(live, vec![UUID_A.to_string(), UUID_B.to_string()]);
    let later = table.live_object_uuids(&user("u1"), t0 + PREVIEW_IDLE_TTL);
    assert_eq!(later, vec![UUID_B.to_string()]);
}

#[test]
fn media_gate_allows_only_pdf_video_and_audio() {
    assert_eq!(media_type_for_name("报告.pdf"), Some("application/pdf"));
    assert_eq!(media_type_for_name("clip.MP4"), Some("video/mp4"));
    assert_eq!(media_type_for_name("song.mp3"), Some("audio/mpeg"));
    assert_eq!(media_type_for_name("movie.mov"), Some("video/quicktime"));
    for name in [
        "page.html",
        "page.htm",
        "icon.svg",
        "setup.exe",
        "a.txt",
        "noext",
        "",
    ] {
        assert_eq!(media_type_for_name(name), None, "{name}");
    }
}

#[test]
fn preview_urls_carry_only_the_token_and_an_encoded_name() {
    let token = object_uuid(42);
    let name = "季度 报告#1?.pdf";
    let url = preview_url(&token, name);
    let prefix = format!("{CLOUD_PREVIEW_ORIGIN}/{token}/");
    let encoded = url.strip_prefix(&prefix).expect("origin/token/name");
    assert!(
        encoded.is_ascii() && !encoded.contains([' ', '#', '?']),
        "{encoded}"
    );
    assert_eq!(urlencoding::decode(encoded).unwrap(), name);
    assert_eq!(
        preview_url(&token, ""),
        format!("{CLOUD_PREVIEW_ORIGIN}/{token}")
    );
    let url = preview_url(&token, "a/../b.pdf");
    let path = url.strip_prefix(CLOUD_PREVIEW_ORIGIN).unwrap();
    assert_eq!(token_of_path(path), Some(token.as_str()));
    assert_eq!(path.matches('/').count(), 2, "文件名里的斜杠要编码");
}

#[cfg(windows)]
#[test]
fn origin_matches_the_wry_windows_rewrite() {
    assert_eq!(
        CLOUD_PREVIEW_ORIGIN,
        format!("http://{CLOUD_PREVIEW_SCHEME}.localhost")
    );
}

#[cfg(not(windows))]
#[test]
fn origin_uses_the_custom_scheme() {
    assert_eq!(
        CLOUD_PREVIEW_ORIGIN,
        format!("{CLOUD_PREVIEW_SCHEME}://localhost")
    );
}
