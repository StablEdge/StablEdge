use super::super::cache;
use super::codes::{
    CLOUD_PREVIEW_BAD_TOKEN, CLOUD_PREVIEW_FORBIDDEN, CLOUD_PREVIEW_METHOD, CLOUD_PREVIEW_NOT_FOUND,
};
use super::constants::CLOUD_PREVIEW_ERROR_HEADER;
use super::protocol::{check_request, refusal_response, serve_token, Refusal};
use super::tokens::TokenTable;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;
use tauri::http::header::{
    ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE,
    CONTENT_SECURITY_POLICY, CONTENT_TYPE, X_CONTENT_TYPE_OPTIONS,
};
use tauri::http::{Method, Response, StatusCode};

const UUID_A: &str = "0123456789abcdef0123456789abcdef";
const TOKEN: &str = "00112233445566778899aabbccddeeff";
const MAIN: &str = crate::ipc::constants::windows::MAIN;
const PDF: &str = "application/pdf";
const BODY: &[u8] = b"%PDF-1.7 hello";

struct Fixture {
    _tmp: tempfile::TempDir,
    user_root: PathBuf,
    file: PathBuf,
    table: Mutex<TokenTable>,
    token: String,
}

/// 缓存根下放一个文件，按 PDF 签发 token（Content-Type 一律以 token 表为准）。
fn fixture(name: &str) -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let user_root = tmp.path().join("user");
    let dir = cache::object_dir(&cache::cache_root(&user_root), UUID_A);
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join(name);
    std::fs::write(&file, BODY).unwrap();
    let canonical = std::fs::canonicalize(&file).unwrap();
    let mut table = TokenTable::default();
    let token = table.issue(&user_root, UUID_A, canonical, PDF, Instant::now());
    Fixture {
        _tmp: tmp,
        user_root,
        file,
        table: Mutex::new(table),
        token,
    }
}

fn serve(fx: &Fixture, user_root: &Path, range: Option<&str>, head: bool) -> Response<Vec<u8>> {
    serve_token(&fx.table, user_root, &fx.token, range, head, Instant::now())
}

fn header<'a>(resp: &'a Response<Vec<u8>>, name: &str) -> Option<&'a str> {
    resp.headers().get(name).and_then(|v| v.to_str().ok())
}

fn assert_refused(resp: &Response<Vec<u8>>, status: StatusCode, code: &str) {
    assert_eq!(resp.status(), status);
    assert_eq!(header(resp, CLOUD_PREVIEW_ERROR_HEADER), Some(code));
    let body = String::from_utf8(resp.body().clone()).unwrap();
    assert!(
        !body.is_empty() && !body.contains('\n') && body.is_ascii(),
        "{body}"
    );
}

fn refused(result: Result<(bool, String), Refusal>) -> Response<Vec<u8>> {
    refusal_response(&result.expect_err("should be refused"))
}

#[test]
fn only_get_and_head_are_allowed() {
    let path = format!("/{TOKEN}/a.pdf");
    assert_eq!(
        check_request(MAIN, &Method::GET, &path),
        Ok((false, TOKEN.to_string()))
    );
    assert_eq!(
        check_request(MAIN, &Method::HEAD, &path),
        Ok((true, TOKEN.to_string()))
    );
    for method in [Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS] {
        let resp = refused(check_request(MAIN, &method, &path));
        assert_refused(&resp, StatusCode::METHOD_NOT_ALLOWED, CLOUD_PREVIEW_METHOD);
    }
}

#[test]
fn only_workspace_windows_are_served() {
    let path = format!("/{TOKEN}/a.pdf");
    let workspace = format!("{}1-1", crate::ipc::constants::windows::WORKSPACE_PREFIX);
    // 0.4.7 多窗口的工作区窗口与主窗口一样放行。
    assert_eq!(
        check_request(&workspace, &Method::GET, &path),
        Ok((false, TOKEN.to_string()))
    );
    for label in [
        "browser-tab-g1-3f6c",
        "browser-tab-g2-agent-1",
        "plugin-window-x",
        "Main",
        "",
    ] {
        let resp = refused(check_request(label, &Method::GET, &path));
        assert_refused(&resp, StatusCode::FORBIDDEN, CLOUD_PREVIEW_FORBIDDEN);
    }
}

#[test]
fn the_first_segment_must_be_a_lowercase_hex_token() {
    assert_eq!(
        check_request(MAIN, &Method::GET, &format!("/{TOKEN}")),
        Ok((false, TOKEN.to_string())),
        "没有文件名段也能用"
    );
    let upper = TOKEN.to_ascii_uppercase();
    let short = &TOKEN[..31];
    let long = format!("{TOKEN}0");
    for path in [
        "/".to_string(),
        String::new(),
        format!("/{upper}/a.pdf"),
        format!("/{short}/a.pdf"),
        format!("/{long}/a.pdf"),
        "/../etc/passwd".to_string(),
        format!("/g{}/a.pdf", &TOKEN[1..]),
        format!("{TOKEN}/a.pdf"),
    ] {
        let resp = refused(check_request(MAIN, &Method::GET, &path));
        assert_refused(&resp, StatusCode::BAD_REQUEST, CLOUD_PREVIEW_BAD_TOKEN);
    }
}

#[test]
fn full_get_uses_the_token_media_type_and_safe_headers() {
    // 扩展名推出的是 octet-stream，Content-Type 以 token 表为准。
    let fx = fixture("report.bin");
    let resp = serve(&fx, &fx.user_root, None, false);
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.body().as_slice(), BODY);
    assert_eq!(header(&resp, CONTENT_TYPE.as_str()), Some(PDF));
    assert_eq!(header(&resp, ACCEPT_RANGES.as_str()), Some("bytes"));
    assert_eq!(header(&resp, CACHE_CONTROL.as_str()), Some("no-store"));
    assert_eq!(
        header(&resp, X_CONTENT_TYPE_OPTIONS.as_str()),
        Some("nosniff")
    );
    assert!(header(&resp, ACCESS_CONTROL_ALLOW_ORIGIN.as_str()).is_none());
    let csp = header(&resp, CONTENT_SECURITY_POLICY.as_str()).unwrap();
    assert!(csp.starts_with("frame-ancestors "), "{csp}");
    assert!(!csp.contains(';'), "只有 frame-ancestors 一条：{csp}");
}

#[test]
fn single_range_returns_partial_content() {
    let fx = fixture("a.pdf");
    let resp = serve(&fx, &fx.user_root, Some("bytes=0-3"), false);
    assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(resp.body().as_slice(), &BODY[..4]);
    assert_eq!(
        header(&resp, CONTENT_RANGE.as_str()),
        Some(format!("bytes 0-3/{}", BODY.len()).as_str())
    );
    assert_eq!(header(&resp, CONTENT_TYPE.as_str()), Some(PDF));
}

#[test]
fn unsatisfiable_range_returns_416() {
    let fx = fixture("a.pdf");
    let range = format!("bytes={}-", BODY.len() + 10);
    let resp = serve(&fx, &fx.user_root, Some(&range), false);
    assert_eq!(resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(
        header(&resp, CONTENT_RANGE.as_str()),
        Some(format!("bytes */{}", BODY.len()).as_str())
    );
}

#[test]
fn head_returns_headers_only() {
    let fx = fixture("a.pdf");
    let resp = serve(&fx, &fx.user_root, None, true);
    assert_eq!(resp.status(), StatusCode::OK);
    assert!(resp.body().is_empty());
    assert_eq!(
        header(&resp, CONTENT_LENGTH.as_str()),
        Some(BODY.len().to_string().as_str())
    );
    assert_eq!(header(&resp, CONTENT_TYPE.as_str()), Some(PDF));
}

#[test]
fn unknown_token_is_not_found() {
    let fx = fixture("a.pdf");
    let resp = serve_token(&fx.table, &fx.user_root, TOKEN, None, false, Instant::now());
    assert_refused(&resp, StatusCode::NOT_FOUND, CLOUD_PREVIEW_NOT_FOUND);
}

#[test]
fn another_account_cannot_use_the_token() {
    let fx = fixture("a.pdf");
    let other = fx.user_root.with_file_name("someone-else");
    let resp = serve(&fx, &other, None, false);
    assert_refused(&resp, StatusCode::NOT_FOUND, CLOUD_PREVIEW_NOT_FOUND);
}

#[test]
fn deleted_file_is_not_found() {
    let fx = fixture("a.pdf");
    std::fs::remove_file(&fx.file).unwrap();
    let resp = serve(&fx, &fx.user_root, None, false);
    assert_refused(&resp, StatusCode::NOT_FOUND, CLOUD_PREVIEW_NOT_FOUND);
}

#[test]
fn files_outside_the_cache_root_are_not_found() {
    let fx = fixture("a.pdf");
    let outside = fx.user_root.join("secret.pdf");
    std::fs::write(&outside, BODY).unwrap();
    let canonical = std::fs::canonicalize(&outside).unwrap();
    let token = fx.table.lock().unwrap().issue(
        &fx.user_root,
        "1".repeat(32).as_str(),
        canonical,
        PDF,
        Instant::now(),
    );
    let resp = serve_token(
        &fx.table,
        &fx.user_root,
        &token,
        None,
        false,
        Instant::now(),
    );
    assert_refused(&resp, StatusCode::NOT_FOUND, CLOUD_PREVIEW_NOT_FOUND);
}
