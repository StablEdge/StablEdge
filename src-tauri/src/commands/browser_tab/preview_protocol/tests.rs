//! 预览协议纯函数回归：root-id 金样、路径段校验、文件读取与拒绝、Range、来源判定。

use super::paths::{
    choose_root, normalize_root_key, parse_preview_path, preview_to_file_url, register_root,
    root_id_for_key, upgrade_file_url, BadPreviewPath,
};
use super::range::{plan_range, PreviewLimits, RangePlan};
use super::serve_resolve::serve;
use crate::commands::browser_tab::nav_tests::restricted_guard;
use crate::security::path_norm::{norm, path_starts_with};
use crate::security::FileSecurityGuard;
use std::path::{Path, PathBuf};
use tauri::http::{HeaderMap, StatusCode};
use url::Url;

const VECTORS: &str = include_str!("../../../../tests/fixtures/preview_root_id_vectors.json");

struct Fixture {
    _tmp: tempfile::TempDir,
    workspace: PathBuf,
    outside: PathBuf,
    guard: FileSecurityGuard,
}

fn fixture() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = tmp.path().join("ws");
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(workspace.join("src/sub")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(
        workspace.join("index.html"),
        "<script type=module src=src/a.mjs></script>",
    )
    .unwrap();
    std::fs::write(workspace.join("src/a.mjs"), "export const a = 1;").unwrap();
    std::fs::write(workspace.join("src/data.json"), "{\"k\":1}").unwrap();
    std::fs::write(workspace.join("src/sub/index.html"), "sub").unwrap();
    std::fs::write(workspace.join("src/空 格.txt"), "0123456789").unwrap();
    std::fs::write(outside.join("secret.txt"), "secret").unwrap();
    let guard = restricted_guard(&tmp.path().join("user"), &workspace);
    Fixture {
        _tmp: tmp,
        workspace,
        outside,
        guard,
    }
}

fn upgrade(fx: &Fixture, rel: &str) -> Url {
    let file = Url::from_file_path(fx.workspace.join(rel)).unwrap();
    upgrade_file_url(&fx.guard, &file).unwrap()
}

fn status_of(fx: &Fixture, path: &str) -> StatusCode {
    serve(&fx.guard, path, None, false, &PreviewLimits::default()).status()
}

fn get(fx: &Fixture, url: &Url, range: Option<&str>) -> (StatusCode, Vec<u8>, HeaderMap) {
    let resp = serve(
        &fx.guard,
        url.path(),
        range,
        false,
        &PreviewLimits::default(),
    );
    (resp.status(), resp.body().clone(), resp.headers().clone())
}

fn root_segment(url: &Url) -> String {
    url.path_segments().unwrap().next().unwrap().to_string()
}

#[test]
fn root_id_matches_golden_vectors() {
    let doc: serde_json::Value = serde_json::from_str(VECTORS).unwrap();
    for v in doc["vectors"].as_array().unwrap() {
        let raw = v["raw"].as_str().unwrap();
        let key = normalize_root_key(raw, v["case_fold"].as_bool().unwrap());
        assert_eq!(key, v["normalized"].as_str().unwrap(), "{raw}");
        assert_eq!(
            root_id_for_key(&key),
            v["root_id"].as_str().unwrap(),
            "{raw}"
        );
    }
}

#[test]
fn upgrade_uses_longest_root_and_serves_module_and_json() {
    let fx = fixture();
    let page = upgrade(&fx, "index.html");
    assert!(super::is_preview_url(&page));
    let module = page.join("src/a.mjs").unwrap();
    assert_eq!(
        root_segment(&module),
        root_segment(&page),
        "same origin + same root"
    );
    let (status, body, headers) = get(&fx, &module, None);
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, b"export const a = 1;");
    assert!(headers["content-type"]
        .to_str()
        .unwrap()
        .starts_with("text/javascript"));
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert!(headers.get("access-control-allow-origin").is_none());
    let (status, _, headers) = get(&fx, &page.join("src/data.json").unwrap(), None);
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers["content-type"], "application/json");
}

#[test]
fn choose_root_prefers_workspace_over_user_root() {
    let fx = fixture();
    let root = norm(&choose_root(&fx.guard, &fx.workspace.join("src/a.mjs")).unwrap());
    let workspace = norm(&fx.workspace);
    assert!(path_starts_with(&root, &workspace) && path_starts_with(&workspace, &root));
}

#[test]
fn directory_serves_index_or_404() {
    let fx = fixture();
    let page = upgrade(&fx, "index.html");
    assert_eq!(get(&fx, &page.join("src/sub/").unwrap(), None).1, b"sub");
    for missing in ["src/", "missing.js"] {
        let status = get(&fx, &page.join(missing).unwrap(), None).0;
        assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");
    }
}

#[test]
fn bad_segments_are_400_and_unknown_root_404() {
    let fx = fixture();
    let id = root_segment(&upgrade(&fx, "index.html"));
    for bad in [
        format!("/{id}/%2E%2E/outside/secret.txt"),
        format!("/{id}/./index.html"),
        format!("/{id}/src%5C..%5Csecret"),
        format!("/{id}/C:%2Fsecret"),
        format!("/{id}/a%00b"),
        format!("/{id}//index.html"),
        "/not-a-root-id/index.html".to_string(),
        "index.html".to_string(),
    ] {
        assert_eq!(status_of(&fx, &bad), StatusCode::BAD_REQUEST, "{bad}");
    }
    assert_eq!(parse_preview_path("/zz"), Err(BadPreviewPath));
    let unknown = status_of(&fx, "/0123456789abcdef/index.html");
    assert_eq!(unknown, StatusCode::NOT_FOUND);
}

#[test]
fn files_outside_scope_or_root_are_rejected() {
    let fx = fixture();
    let escaped = Url::from_file_path(fx.outside.join("secret.txt")).unwrap();
    assert!(upgrade_file_url(&fx.guard, &escaped).is_err());
    // 根已登记、但请求时 fs_guard 已不放行（例如工作区切换后）：403。
    let outside_id = register_root(&fx.outside).unwrap();
    let status = status_of(&fx, &format!("/{outside_id}/secret.txt"));
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[cfg(windows)]
fn make_dir_link(target: &Path, link: &Path) -> bool {
    std::os::windows::fs::symlink_dir(target, link).is_ok()
}

#[cfg(not(windows))]
fn make_dir_link(target: &Path, link: &Path) -> bool {
    std::os::unix::fs::symlink(target, link).is_ok()
}

#[test]
fn symlink_escape_is_rejected_when_supported() {
    let fx = fixture();
    let link = fx.workspace.join("link");
    if !make_dir_link(&fx.outside, &link) {
        return; // 无创建符号链接权限（未开开发者模式）时跳过。
    }
    let page = upgrade(&fx, "index.html");
    let status = get(&fx, &page.join("link/secret.txt").unwrap(), None).0;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[test]
fn range_requests_return_206_416_and_head_has_no_body() {
    let fx = fixture();
    let url = upgrade(&fx, "src/空 格.txt");
    let (status, body, headers) = get(&fx, &url, Some("bytes=2-4"));
    assert_eq!(
        (status, body.as_slice()),
        (StatusCode::PARTIAL_CONTENT, &b"234"[..])
    );
    assert_eq!(headers["content-range"], "bytes 2-4/10");
    assert_eq!(headers["accept-ranges"], "bytes");
    assert_eq!(get(&fx, &url, Some("bytes=-3")).1, b"789");
    assert_eq!(get(&fx, &url, Some("bytes=7-")).1, b"789");
    let (status, _, headers) = get(&fx, &url, Some("bytes=10-"));
    assert_eq!(status, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(headers["content-range"], "bytes */10");
    let head = serve(&fx.guard, url.path(), None, true, &PreviewLimits::default());
    assert_eq!(head.status(), StatusCode::OK);
    assert!(head.body().is_empty());
    assert_eq!(head.headers()["content-length"], "10");
}

#[test]
fn range_planner_caps_chunks_and_rejects_huge_full_reads() {
    let limits = PreviewLimits {
        max_full_bytes: 100,
        max_range_chunk_bytes: 8,
    };
    assert_eq!(plan_range(None, 100, &limits), RangePlan::Full);
    assert_eq!(plan_range(None, 101, &limits), RangePlan::TooLarge);
    assert_eq!(
        plan_range(Some("bytes=0-"), 101, &limits),
        RangePlan::Partial { start: 0, end: 7 }
    );
    for (spec, len, expected) in [
        ("bytes=-0", 10, RangePlan::Unsatisfiable),
        ("bytes=0-1,3-4", 10, RangePlan::Full),
        ("bytes=5-2", 10, RangePlan::Full),
        ("bytes=0-0", 0, RangePlan::Unsatisfiable),
    ] {
        assert_eq!(plan_range(Some(spec), len, &limits), expected, "{spec}");
    }
    let fx = fixture();
    let url = upgrade(&fx, "src/空 格.txt");
    let tiny = PreviewLimits {
        max_full_bytes: 4,
        max_range_chunk_bytes: 2,
    };
    let resp = serve(&fx.guard, url.path(), None, false, &tiny);
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let resp = serve(&fx.guard, url.path(), Some("bytes=0-"), false, &tiny);
    assert_eq!(resp.body().as_slice(), b"01");
}

#[test]
fn preview_url_maps_back_to_file_url_with_query_and_fragment() {
    let fx = fixture();
    let mut file = Url::from_file_path(fx.workspace.join("src/空 格.txt")).unwrap();
    file.set_query(Some("x=1"));
    file.set_fragment(Some("top"));
    let preview = upgrade_file_url(&fx.guard, &file).unwrap();
    assert_eq!(preview.query(), Some("x=1"));
    assert_eq!(preview.fragment(), Some("top"));
    let back = preview_to_file_url(&preview).unwrap();
    assert_eq!(back.query(), Some("x=1"));
    assert_eq!(back.fragment(), Some("top"));
    let back_path = back.to_file_path().unwrap();
    assert!(path_starts_with(&back_path, &norm(&fx.workspace)));
    assert!(back_path.ends_with(Path::new("src").join("空 格.txt")));
    let unknown = Url::parse(&format!("{}0123456789abcdef/a.html", preview_origin())).unwrap();
    assert_eq!(preview_to_file_url(&unknown), None);
}

fn preview_origin() -> String {
    format!("{}/", super::constants::PREVIEW_ORIGIN)
}
