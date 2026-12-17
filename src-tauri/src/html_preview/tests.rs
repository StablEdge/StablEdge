//! HTML 脚本预览端口的回归：CSP 各档位、桥脚本注入、会话表、范围判定与端到端响应。

use super::constants::{BRIDGE_ASSET, INJECTED_ATTR, MAX_SESSIONS, SESSION_IDLE_TTL};
use super::csp::content_security_policy;
use super::inject::inject_bridge;
use super::scope::{plan_session, resolve_request, OpenRefusal};
use super::serve::{host_allowed, respond, PreviewRequest};
use super::session::{is_token, HtmlPreviewNetwork, PreviewSession, SessionStore};
use crate::security::user_config::{AccessScope, UserConfig};
use crate::security::FileSecurityGuard;
use axum::http::StatusCode;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const PORT: u16 = 40_123;
const HOST: &str = "127.0.0.1:40123";

/// Restricted 口径的守卫：只放行 user_root / kb / projects_home 与激活工作区。
fn restricted_guard(user_root: &Path, workspace: &Path) -> FileSecurityGuard {
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = user_root.join("kb");
    config.workspace_paths = Vec::new();
    std::fs::create_dir_all(&config.knowledge_base_path).unwrap();
    let mut guard = FileSecurityGuard::new(&config, user_root, &user_root.join("conversations"));
    guard.set_workspace_runtime(
        user_root.join("projects"),
        Some(workspace.to_path_buf()),
        true,
    );
    guard
}

struct Fixture {
    _root: tempfile::TempDir,
    _outside: tempfile::TempDir,
    guard: FileSecurityGuard,
    /// 工作区里的页面目录 `site/`（入口 `index.html`）。
    site: PathBuf,
    /// 工作区外（Restricted 下 fs_guard 拒绝）的页面目录。
    outside_site: PathBuf,
}

fn write(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let user_root = root.path().join("user");
    let workspace = root.path().join("ws");
    std::fs::create_dir_all(&user_root).unwrap();
    let site = workspace.join("site");
    write(
        &site.join("index.html"),
        "<!doctype html><html><head><title>t</title></head><body>hi</body></html>",
    );
    write(&site.join("app.js"), "console.log(1)");
    write(&site.join("lib/mod.mjs"), "export const a = 1;");
    write(&site.join("data.json"), "{}");
    write(&site.join("notes.txt"), "secret");
    write(&workspace.join("secret.js"), "parent dir");
    std::fs::create_dir_all(site.join("folder.js")).unwrap();
    let outside_site = outside.path().join("downloads");
    write(
        &outside_site.join("page.html"),
        "<html><body>x</body></html>",
    );
    write(&outside_site.join("app.js"), "1");
    let guard = restricted_guard(&user_root, &workspace);
    Fixture {
        guard,
        site: site.canonicalize().unwrap(),
        outside_site: outside_site.canonicalize().unwrap(),
        _root: root,
        _outside: outside,
    }
}

fn session_for(fx: &Fixture, page: &Path) -> PreviewSession {
    let plan = plan_session(&fx.guard, page).expect("plan");
    PreviewSession {
        root: plan.root,
        guarded: plan.guarded,
        network: HtmlPreviewNetwork::Resources,
    }
}

// ---------------- CSP ----------------

fn directive<'a>(csp: &'a str, name: &str) -> &'a str {
    csp.split("; ")
        .find(|d| d.starts_with(&format!("{name} ")))
        .unwrap_or_else(|| panic!("missing {name} in {csp}"))
}

const FETCH_DIRECTIVES: &[&str] = &[
    "script-src",
    "style-src",
    "img-src",
    "font-src",
    "media-src",
    "connect-src",
    "worker-src",
    "frame-src",
];

#[test]
fn csp_never_allows_http_localhost_or_ipc_in_any_tier() {
    for network in [
        HtmlPreviewNetwork::Offline,
        HtmlPreviewNetwork::Resources,
        HtmlPreviewNetwork::Full,
    ] {
        let csp = content_security_policy(network);
        for name in FETCH_DIRECTIVES {
            let d = directive(&csp, name);
            for banned in ["http:", "localhost", "127.0.0.1", "ipc", "*"] {
                assert!(!d.contains(banned), "{network:?} {d} contains {banned}");
            }
        }
        assert_eq!(directive(&csp, "default-src"), "default-src 'none'");
        assert_eq!(directive(&csp, "form-action"), "form-action 'none'");
        assert_eq!(directive(&csp, "object-src"), "object-src 'none'");
        assert!(directive(&csp, "frame-ancestors").contains("'self'"));
    }
}

#[test]
fn csp_tiers_open_network_step_by_step() {
    // 只看取资源 / 连接 / 嵌 frame 的指令：frame-ancestors 列的是宿主窗口自己的源
    // （含 https://tauri.localhost），不是页面能去的地方。
    let offline = content_security_policy(HtmlPreviewNetwork::Offline);
    for name in FETCH_DIRECTIVES {
        let d = directive(&offline, name);
        assert!(!d.contains("https:") && !d.contains("wss:"), "offline {d}");
    }
    assert!(directive(&offline, "script-src").contains("'unsafe-inline'"));

    let resources = content_security_policy(HtmlPreviewNetwork::Resources);
    for name in [
        "script-src",
        "style-src",
        "img-src",
        "font-src",
        "media-src",
    ] {
        assert!(directive(&resources, name).contains("https:"), "{name}");
    }
    assert!(!directive(&resources, "connect-src").contains("https:"));
    assert!(!directive(&resources, "frame-src").contains("https:"));

    let full = content_security_policy(HtmlPreviewNetwork::Full);
    let connect = directive(&full, "connect-src");
    assert!(connect.contains("https:") && connect.contains("wss:"));
}

// ---------------- 注入 ----------------

fn injected(html: &str) -> String {
    String::from_utf8(inject_bridge(html.as_bytes(), "tok")).unwrap()
}

#[test]
fn bridge_goes_right_after_head_open_tag_and_skips_header() {
    let out = injected(
        "<!DOCTYPE html><html><body><header>x</header></body><head lang=\"x\"></head></html>",
    );
    let tag_at = out
        .find(&format!("<script {INJECTED_ATTR}=\"bridge\""))
        .unwrap();
    assert_eq!(&out[tag_at - 1..tag_at], ">");
    assert!(out[..tag_at].ends_with("<head lang=\"x\">"));
    assert!(out.contains(&format!("/html-preview/tok/{BRIDGE_ASSET}")));
}

#[test]
fn bridge_falls_back_to_html_then_doctype_then_start() {
    assert!(injected("<HTML class=a><body></body></HTML>").starts_with("<HTML class=a><script"));
    assert!(injected("<!doctype html>\n<p>x</p>").starts_with("<!doctype html><script"));
    assert!(injected("<p>x</p>").starts_with("<script"));
}

#[test]
fn bridge_injection_keeps_non_utf8_bytes() {
    let mut html = b"<html><head><meta charset=gbk></head><body>".to_vec();
    html.extend_from_slice(&[0xc4, 0xe3, 0xba, 0xc3]);
    let out = inject_bridge(&html, "tok");
    assert!(out.ends_with(&[0xc4, 0xe3, 0xba, 0xc3]));
}

// ---------------- 会话表 ----------------

fn dummy_session() -> PreviewSession {
    PreviewSession {
        root: PathBuf::from("x"),
        guarded: true,
        network: HtmlPreviewNetwork::Offline,
    }
}

#[test]
fn tokens_are_64_lower_hex_and_unique() {
    let store = SessionStore::new();
    let a = store.insert(dummy_session());
    let b = store.insert(dummy_session());
    assert!(is_token(&a) && is_token(&b));
    assert_ne!(a, b);
    assert!(!is_token(&a.to_uppercase()));
    assert!(!is_token("../etc"));
    assert!(store.get("0".repeat(64).as_str()).is_none());
}

#[test]
fn idle_sessions_expire_and_access_renews() {
    let store = SessionStore::new();
    let t0 = Instant::now();
    let token = store.insert_at(dummy_session(), t0);
    let almost = t0 + SESSION_IDLE_TTL - Duration::from_secs(1);
    assert!(store.get_at(&token, almost).is_some());
    // 续期后从 `almost` 起算。
    assert!(store.get_at(&token, almost + SESSION_IDLE_TTL).is_some());
    let later = almost + SESSION_IDLE_TTL * 3;
    assert!(store.get_at(&token, later).is_none());
    assert_eq!(store.len(), 0);
}

#[test]
fn store_evicts_least_recently_used_beyond_limit_and_clear_revokes_all() {
    let store = SessionStore::new();
    let t0 = Instant::now();
    let first = store.insert_at(dummy_session(), t0);
    for i in 1..MAX_SESSIONS {
        store.insert_at(dummy_session(), t0 + Duration::from_millis(i as u64));
    }
    assert_eq!(store.len(), MAX_SESSIONS);
    store.insert_at(dummy_session(), t0 + Duration::from_secs(10));
    assert_eq!(store.len(), MAX_SESSIONS);
    assert!(store.get_at(&first, t0 + Duration::from_secs(11)).is_none());
    assert!(store.remove(&store.insert(dummy_session())));
    assert!(!store.remove(&first));
    store.clear();
    assert_eq!(store.len(), 0);
}

#[test]
fn only_exact_loopback_host_with_preview_port_is_allowed() {
    assert!(host_allowed(Some(HOST), PORT));
    for bad in [
        None,
        Some("localhost:40123"),
        Some("127.0.0.1"),
        Some("127.0.0.1:1"),
        Some("evil.example:40123"),
    ] {
        assert!(!host_allowed(bad, PORT), "{bad:?}");
    }
}

// ---------------- 范围 ----------------

#[test]
fn plan_marks_workspace_file_guarded_and_outside_file_unguarded() {
    let fx = fixture();
    let inside = plan_session(&fx.guard, &fx.site.join("index.html")).unwrap();
    assert!(inside.guarded && inside.in_workspace);
    assert_eq!(inside.entry, "index.html");
    assert!(crate::security::path_norm::path_starts_with(
        &fx.site,
        &inside.root
    ));
    assert!(crate::security::path_norm::path_starts_with(
        &inside.root,
        &fx.site
    ));

    let outside = plan_session(&fx.guard, &fx.outside_site.join("page.html")).unwrap();
    assert!(!outside.guarded && !outside.in_workspace);
}

#[test]
fn plan_refuses_non_html_and_missing_files() {
    let fx = fixture();
    assert_eq!(
        plan_session(&fx.guard, &fx.site.join("app.js")),
        Err(OpenRefusal::NotHtml)
    );
    assert_eq!(
        plan_session(&fx.guard, &fx.site.join("missing.html")),
        Err(OpenRefusal::NotFound)
    );
}

#[test]
fn requests_reach_only_whitelisted_files_inside_the_page_directory() {
    let fx = fixture();
    let session = session_for(&fx, &fx.site.join("index.html"));
    let check = |p: &str| resolve_request(&fx.guard, &session, p).map(|_| ());
    assert_eq!(check("index.html"), Ok(()));
    assert_eq!(check("app.js"), Ok(()));
    assert_eq!(check("lib/mod.mjs"), Ok(()));
    assert_eq!(check("data.json"), Ok(()));
    // 上级目录、编码过的 `..`、段里藏分隔符、盘符。
    for bad in [
        "../secret.js",
        "%2e%2e/secret.js",
        "lib%2F..%2F..%2Fsecret.js",
        "lib/./mod.mjs",
        "C:%5CWindows%5Cwin.ini",
        "lib//mod.mjs",
    ] {
        assert_eq!(check(bad), Err(StatusCode::BAD_REQUEST), "{bad}");
    }
    assert_eq!(check("notes.txt"), Err(StatusCode::FORBIDDEN));
    assert_eq!(check("missing.js"), Err(StatusCode::NOT_FOUND));
    assert_eq!(check("folder.js"), Err(StatusCode::NOT_FOUND));
}

#[test]
fn outside_session_still_confined_to_its_directory() {
    let fx = fixture();
    let session = session_for(&fx, &fx.outside_site.join("page.html"));
    assert!(!session.guarded);
    assert!(resolve_request(&fx.guard, &session, "app.js").is_ok());
    assert_eq!(
        resolve_request(&fx.guard, &session, "../x.js"),
        Err(StatusCode::BAD_REQUEST)
    );
}

#[cfg(unix)]
#[test]
fn symlink_escape_is_rejected() {
    let fx = fixture();
    let link = fx.site.join("escape.js");
    std::os::unix::fs::symlink(fx.site.parent().unwrap().join("secret.js"), &link).unwrap();
    let session = session_for(&fx, &fx.site.join("index.html"));
    assert_eq!(
        resolve_request(&fx.guard, &session, "escape.js"),
        Err(StatusCode::FORBIDDEN)
    );
}

// ---------------- 端到端 ----------------

struct Served {
    status: StatusCode,
    csp: Option<String>,
    content_type: Option<String>,
    body: Vec<u8>,
}

fn serve(
    store: &SessionStore,
    guard: &tokio::sync::RwLock<FileSecurityGuard>,
    token: &str,
    path: &str,
    host: Option<&str>,
) -> Served {
    let resp = respond(
        store,
        guard,
        PreviewRequest {
            token,
            path,
            host,
            range: None,
            head: false,
        },
    );
    let header = |name: &str| {
        resp.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
    };
    let status = resp.status();
    let csp = header("content-security-policy");
    let content_type = header("content-type");
    let body = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(axum::body::to_bytes(resp.into_body(), usize::MAX))
        .unwrap()
        .to_vec();
    Served {
        status,
        csp,
        content_type,
        body,
    }
}

#[test]
fn end_to_end_page_gets_bridge_and_csp_and_bad_requests_are_refused() {
    let fx = fixture();
    let store = SessionStore::new();
    store.set_port(PORT);
    let session = session_for(&fx, &fx.site.join("index.html"));
    let token = store.insert(session);
    let guard = tokio::sync::RwLock::new(fx.guard);

    let page = serve(&store, &guard, &token, "index.html", Some(HOST));
    assert_eq!(page.status, StatusCode::OK);
    let html = String::from_utf8(page.body).unwrap();
    assert!(html.contains(&format!("<head><script {INJECTED_ATTR}=\"bridge\"")));
    let csp = page.csp.unwrap();
    assert_eq!(csp, content_security_policy(HtmlPreviewNetwork::Resources));

    let bridge = serve(&store, &guard, &token, BRIDGE_ASSET, Some(HOST));
    assert_eq!(bridge.status, StatusCode::OK);
    assert!(bridge.content_type.unwrap().starts_with("text/javascript"));
    assert!(String::from_utf8(bridge.body)
        .unwrap()
        .contains("stabledge.htmlPreview"));

    let script = serve(&store, &guard, &token, "app.js", Some(HOST));
    assert_eq!(script.status, StatusCode::OK);
    assert_eq!(script.body, b"console.log(1)");
    assert!(
        script.csp.is_some(),
        "subresources carry the same CSP (workers, svg documents)"
    );

    let txt = serve(&store, &guard, &token, "notes.txt", Some(HOST));
    assert_eq!(txt.status, StatusCode::FORBIDDEN);
    assert!(txt.csp.is_some());

    let rebinding = serve(
        &store,
        &guard,
        &token,
        "index.html",
        Some("evil.example:40123"),
    );
    assert_eq!(rebinding.status, StatusCode::MISDIRECTED_REQUEST);

    let forged = serve(&store, &guard, &"0".repeat(64), "index.html", Some(HOST));
    assert_eq!(forged.status, StatusCode::NOT_FOUND);

    store.remove(&token);
    let closed = serve(&store, &guard, &token, "index.html", Some(HOST));
    assert_eq!(closed.status, StatusCode::NOT_FOUND);
}

#[test]
fn requests_before_port_is_bound_are_unavailable() {
    let store = SessionStore::new();
    let token = store.insert(dummy_session());
    let fx = fixture();
    let guard = tokio::sync::RwLock::new(fx.guard);
    let served = serve(&store, &guard, &token, "index.html", Some(HOST));
    assert_eq!(served.status, StatusCode::SERVICE_UNAVAILABLE);
}
