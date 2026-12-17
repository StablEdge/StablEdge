//! 大文件策略回归：3D 资源 MIME、HTML 页面 64 MiB 上限、子资源不带 Range 整块返回、
//! 子资源上限的具名错误、Range 206 / 越界 416、路径越界仍被拒。

use super::codes::{
    PREVIEW_FILE_TOO_LARGE, PREVIEW_PAGE_TOO_LARGE, PREVIEW_READ_BUFFER_UNAVAILABLE,
    PREVIEW_SUBRESOURCE_TOO_LARGE,
};
use super::constants::{MAX_FULL_RESPONSE_BYTES, PREVIEW_ERROR_CODE_HEADER};
use super::mime::mime_for_path;
use super::paths::{register_root, upgrade_file_url};
use super::range::PreviewLimits;
use super::read_budget::ReadBudget;
use super::serve_resolve::{serve, serve_with_budget, serve_with_policy};
use super::size_policy::{size_class, SizeClass, SubresourcePolicy};
use crate::commands::browser_tab::nav_tests::restricted_guard;
use crate::security::FileSecurityGuard;
use std::path::{Path, PathBuf};
use tauri::http::{Response, StatusCode};
use url::Url;

/// 注入的小上限：整块 4 字节、Range 截短 2 字节；子资源整块 100 字节、每次读 3 字节。
const TINY: PreviewLimits = PreviewLimits {
    max_full_bytes: 4,
    max_range_chunk_bytes: 2,
};
const TINY_POLICY: SubresourcePolicy = SubresourcePolicy {
    max_full_bytes: 100,
    read_chunk_bytes: 3,
};
const MODEL_BYTES: &[u8] = b"glTF-binary-0123456789";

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
    std::fs::create_dir_all(workspace.join("models")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(workspace.join("index.html"), "<html>0123456789</html>").unwrap();
    std::fs::write(workspace.join("models/robot.glb"), MODEL_BYTES).unwrap();
    std::fs::write(workspace.join("notes.txt"), "0123456789").unwrap();
    std::fs::write(outside.join("secret.glb"), MODEL_BYTES).unwrap();
    let guard = restricted_guard(&tmp.path().join("user"), &workspace);
    Fixture {
        _tmp: tmp,
        workspace,
        outside,
        guard,
    }
}

fn path_of(fx: &Fixture, rel: &str) -> String {
    let file = Url::from_file_path(fx.workspace.join(rel)).unwrap();
    upgrade_file_url(&fx.guard, &file)
        .unwrap()
        .path()
        .to_string()
}

fn tiny(fx: &Fixture, rel: &str, range: Option<&str>) -> Response<Vec<u8>> {
    serve_with_policy(
        &fx.guard,
        &path_of(fx, rel),
        range,
        false,
        &TINY,
        &TINY_POLICY,
    )
}

fn error_code(resp: &Response<Vec<u8>>) -> &str {
    resp.headers()[PREVIEW_ERROR_CODE_HEADER].to_str().unwrap()
}

#[test]
fn three_d_asset_types_have_specific_mime() {
    for (name, mime) in [
        ("scene.gltf", "model/gltf+json"),
        ("scene.GLB", "model/gltf-binary"),
        ("scene.bin", "application/octet-stream"),
        ("env.hdr", "image/vnd.radiance"),
        ("tex.ktx2", "image/ktx2"),
    ] {
        assert_eq!(mime_for_path(Path::new(name)), mime, "{name}");
    }
}

#[test]
fn size_class_separates_page_subresource_and_other() {
    assert_eq!(size_class(Path::new("a.HTML")), SizeClass::Page);
    assert_eq!(size_class(Path::new("a.xhtml")), SizeClass::Page);
    for name in [
        "a.js", "a.mjs", "a.glb", "a.gltf", "a.bin", "a.hdr", "a.ktx2", "a.css",
    ] {
        assert_eq!(
            size_class(Path::new(name)),
            SizeClass::Subresource,
            "{name}"
        );
    }
    assert_eq!(size_class(Path::new("a.txt")), SizeClass::Other);
    assert_eq!(size_class(Path::new("noext")), SizeClass::Other);
}

#[test]
fn oversized_html_page_gets_named_code_and_reason() {
    let fx = fixture();
    let resp = tiny(&fx, "index.html", None);
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(error_code(&resp), PREVIEW_PAGE_TOO_LARGE);
    let body = String::from_utf8(resp.body().clone()).unwrap();
    assert!(body.contains("HTML") && body.contains("MiB"), "{body}");
    assert!(!body.contains("index.html"), "正文不回显文件名");
}

#[test]
fn other_types_keep_the_full_limit_with_named_code() {
    let fx = fixture();
    let resp = tiny(&fx, "notes.txt", None);
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(error_code(&resp), PREVIEW_FILE_TOO_LARGE);
}

#[test]
fn subresource_over_full_limit_is_returned_whole_without_range() {
    let fx = fixture();
    // 22 字节 > 整块上限 4，但 < 子资源上限 100；每次读 3 字节，分块拼完整。
    let resp = tiny(&fx, "models/robot.glb", None);
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.body().as_slice(), MODEL_BYTES);
    assert_eq!(resp.headers()["content-type"], "model/gltf-binary");
}

#[test]
fn subresource_with_range_still_gets_206() {
    let fx = fixture();
    let resp = tiny(&fx, "models/robot.glb", Some("bytes=0-"));
    assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(resp.body().as_slice(), b"gl");
    assert_eq!(resp.headers()["content-range"], "bytes 0-1/22");
}

#[test]
fn out_of_bounds_range_is_416() {
    let fx = fixture();
    let resp = tiny(&fx, "models/robot.glb", Some("bytes=22-"));
    assert_eq!(resp.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(resp.headers()["content-range"], "bytes */22");
}

#[test]
fn subresource_over_its_own_limit_gets_named_code() {
    let fx = fixture();
    let policy = SubresourcePolicy {
        max_full_bytes: 10,
        read_chunk_bytes: 3,
    };
    let path = path_of(&fx, "models/robot.glb");
    let resp = serve_with_policy(&fx.guard, &path, None, false, &TINY, &policy);
    assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(error_code(&resp), PREVIEW_SUBRESOURCE_TOO_LARGE);
    let body = String::from_utf8(resp.body().clone()).unwrap();
    assert!(body.contains("拆分或压缩"), "{body}");
}

#[test]
fn subresource_exactly_at_its_limit_is_returned_whole() {
    let fx = fixture();
    let exact = SubresourcePolicy {
        max_full_bytes: u64::try_from(MODEL_BYTES.len()).unwrap(),
        read_chunk_bytes: 3,
    };
    let path = path_of(&fx, "models/robot.glb");
    let resp = serve_with_policy(&fx.guard, &path, None, false, &TINY, &exact);
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.body().as_slice(), MODEL_BYTES);
}

#[test]
fn full_read_over_inflight_budget_gets_503_with_named_code() {
    let fx = fixture();
    let path = path_of(&fx, "models/robot.glb");
    let len = u64::try_from(MODEL_BYTES.len()).unwrap();
    let budget = ReadBudget::new(len);
    let held = budget
        .try_acquire(1)
        .expect("先占掉 1 字节，模拟另一个在途读取");
    let resp = serve_with_budget(&fx.guard, &path, None, &TINY, &TINY_POLICY, &budget);
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error_code(&resp), PREVIEW_READ_BUFFER_UNAVAILABLE);
    let body = String::from_utf8(resp.body().clone()).unwrap();
    assert!(body.contains("MiB") && !body.contains("robot"), "{body}");
    drop(held);
    let resp = serve_with_budget(&fx.guard, &path, None, &TINY, &TINY_POLICY, &budget);
    assert_eq!(resp.status(), StatusCode::OK, "在途读取释放后放行");
    assert_eq!(resp.body().as_slice(), MODEL_BYTES);
    assert_eq!(budget.in_flight(), 0, "响应返回后预占已释放");
}

#[test]
fn range_reads_are_not_charged_to_the_inflight_budget() {
    let fx = fixture();
    let path = path_of(&fx, "models/robot.glb");
    let budget = ReadBudget::new(0);
    let resp = serve_with_budget(&fx.guard, &path, None, &TINY, &TINY_POLICY, &budget);
    assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);
    let ranged = serve_with_budget(
        &fx.guard,
        &path,
        Some("bytes=0-"),
        &TINY,
        &TINY_POLICY,
        &budget,
    );
    assert_eq!(ranged.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(ranged.body().as_slice(), b"gl");
}

#[test]
fn path_escapes_are_still_rejected_for_subresources() {
    let fx = fixture();
    let id = path_of(&fx, "index.html")
        .trim_start_matches('/')
        .split('/')
        .next()
        .unwrap()
        .to_string();
    let traversal = format!("/{id}/%2E%2E/outside/secret.glb");
    let resp = serve_with_policy(&fx.guard, &traversal, None, false, &TINY, &TINY_POLICY);
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let outside_id = register_root(&fx.outside).unwrap();
    let escaped = format!("/{outside_id}/secret.glb");
    let resp = serve_with_policy(&fx.guard, &escaped, None, false, &TINY, &TINY_POLICY);
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
}

#[test]
fn real_subresource_over_64_mib_is_returned_whole_with_default_limits() {
    let fx = fixture();
    let big = fx.workspace.join("models/big.bin");
    let len = MAX_FULL_RESPONSE_BYTES + 1;
    let file = std::fs::File::create(&big).unwrap();
    file.set_len(len).unwrap();
    drop(file);
    let path = path_of(&fx, "models/big.bin");
    let resp = serve(&fx.guard, &path, None, false, &PreviewLimits::default());
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(u64::try_from(resp.body().len()).unwrap(), len);
    let head = serve(&fx.guard, &path, None, true, &PreviewLimits::default());
    assert_eq!(head.headers()["content-length"], len.to_string().as_str());
}
