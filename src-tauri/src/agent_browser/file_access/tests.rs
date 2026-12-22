use super::index_page::{escape_html, render, IndexEntry};
use super::test_judge::{RootJudge, OUTSIDE_REASON, PROTECTED_NAME, PROTECTED_REASON};
use super::verdict::{build_index, judge_url, FileVerdict};
use super::*;
use ::url::Url;
use std::path::{Component, PathBuf};

const THREAD: &str = "thread-test";

fn url_of(path: &std::path::Path) -> String {
    Url::from_file_path(path).expect("file url").to_string()
}

// ── URL → 路径 ──────────────────────────────────────────────

#[test]
#[cfg_attr(target_os = "macos", ignore = "Windows 盘符路径用例；mac 见 tests_macos.rs（保护清单 §51）")]
fn accepts_plain_drive_paths_and_whatwg_normalisations() {
    let expected = PathBuf::from(r"C:\dir\a.txt");
    for raw in [
        "file:///C:/dir/a.txt",
        "file://localhost/C:/dir/a.txt",
        "FILE:///C:/dir/a.txt",
        r"file:///C:\dir\a.txt",
        "file:///C:/dir/sub/%2e%2e/a.txt",
        "file:///C:/dir/sub/../a.txt",
        "  file:///C:/dir/a.txt  ",
    ] {
        assert_eq!(file_url_to_path(raw).unwrap(), expected, "{raw}");
    }
    assert_eq!(
        file_url_to_path("file:///C:/my%20dir/a.txt").unwrap(),
        PathBuf::from(r"C:\my dir\a.txt")
    );
}

#[test]
#[cfg_attr(target_os = "macos", ignore = "Windows 盘符路径用例；mac 见 tests_macos.rs（保护清单 §51）")]
fn dot_dot_never_survives_conversion() {
    let path = file_url_to_path("file:///C:/a/../../../Windows/win.ini").unwrap();
    assert!(!path.components().any(|c| c == Component::ParentDir));
    assert_eq!(path, PathBuf::from(r"C:\Windows\win.ini"));
}

#[test]
#[cfg_attr(target_os = "macos", ignore = "Windows 语义：mac 上 file:///a.txt 是合法绝对路径；见 tests_macos.rs（保护清单 §51）")]
fn rejects_hosts_device_paths_and_relative_forms() {
    for raw in [
        "file://server/share/a.txt",
        "file:////server/share/a.txt",
        "file://///server/share/a.txt",
        r"file:///\\server\share\a.txt",
        "file:////?/C:/a.txt",
        "file:////./C:/a.txt",
        "file:///C:",
        "file:///a.txt",
        "file:///",
    ] {
        assert!(file_url_to_path(raw).is_err(), "{raw} must be rejected");
    }
}

/// URL 解析会把多斜杠 + `.` / `?` 折叠成像普通盘符的路径，必须在解析前后都认出来。
#[test]
fn rejects_device_paths_hidden_behind_slashes_encoding_or_whitespace() {
    for raw in [
        "file://///./C:/a.txt",
        "file:////?/C:/a.txt",
        "file:///%2F%2F./C:/a.txt",
        "file:///%5C%5C.%5CC:/a.txt",
        "file:////%2e/C:/a.txt",
        r"file:///\\.\C:\a.txt",
        r"file:///\\?\C:\a.txt",
        "file://localhost//./C:/a.txt",
        "file:////\t./C:/a.txt",
        "FILE:////./C:/a.txt",
        "file:////C:/a.txt",
    ] {
        assert!(file_url_to_path(raw).is_err(), "{raw} must be rejected");
    }
}

#[test]
#[cfg_attr(target_os = "macos", ignore = "Windows 盘符路径用例；mac 见 tests_macos.rs（保护清单 §51）")]
fn drive_prefix_check_rejects_device_namespace_and_unc() {
    assert!(check_drive_prefix(Path::new(r"C:\dir\a.txt")).is_ok());
    assert!(check_drive_prefix(Path::new(r"\\?\C:\dir\a.txt")).is_ok());
    for raw in [
        r"\\.\C:\a.txt",
        r"\\.\pipe\x",
        r"\\?\UNC\server\share\a.txt",
        r"\\?\GLOBALROOT\Device\HarddiskVolume1\a.txt",
        r"\\server\share\a.txt",
        r"dir\a.txt",
    ] {
        assert!(check_drive_prefix(Path::new(raw)).is_err(), "{raw}");
    }
}

#[test]
fn rejects_encoded_separators_and_nul() {
    for raw in [
        "file:///C:/dir%5c..%5csecret.txt",
        "file:///C:/dir%5C..%5Csecret.txt",
        "file:///C:/dir%2f..%2fsecret.txt",
        "file:///C:/a.txt%00.png",
    ] {
        let err = file_url_to_path(raw).unwrap_err();
        assert!(err.contains("encoded"), "{raw}: {err}");
    }
}

#[test]
fn rejects_streams_aliases_and_device_names() {
    for raw in [
        "file:///C:/dir/a.txt%3A%3A$DATA",
        "file:///C:/dir/a.txt:stream",
        "file:///C:/dir./a.txt",
        "file:///C:/dir%20/a.txt",
        "file:///C:/dir/a.txt.",
        "file:///C:/CON",
        "file:///C:/dir/nul.txt",
        "file:///C:/dir/com1",
        "file:///C:/dir/a*.txt",
    ] {
        assert!(file_url_to_path(raw).is_err(), "{raw} must be rejected");
    }
}

#[test]
fn rejects_non_file_schemes_and_garbage() {
    for raw in [
        "https://example.com/a",
        "view-source:file:///C:/a.txt",
        "nope",
    ] {
        assert!(file_url_to_path(raw).is_err(), "{raw}");
    }
}

#[test]
fn is_file_url_is_case_insensitive_and_exact() {
    assert!(is_file_url("file:///C:/a"));
    assert!(is_file_url("  FILE:///C:/a"));
    assert!(!is_file_url("files:///C:/a"));
    assert!(!is_file_url("fil"));
    assert!(!is_file_url("view-source:file:///C:/a"));
}

#[test]
fn url_rejected_message_carries_the_error_code() {
    assert_eq!(
        url_rejected_message("why"),
        format!("{ERROR_FILE_URL_REJECTED}: why")
    );
}

// ── 索引页 ──────────────────────────────────────────────────

#[test]
fn index_page_escapes_names_and_hrefs() {
    assert_eq!(
        escape_html(r#"<a href="x">&'"#),
        "&lt;a href=&quot;x&quot;&gt;&amp;&#39;"
    );
    let entries = vec![IndexEntry {
        name: "<script>alert(1)</script>".to_string(),
        is_dir: false,
        href: "file:///C:/x/%3Cscript%3E".to_string(),
    }];
    let html = render("C:\\x", &entries, false);
    assert!(!html.contains("<script>"), "{html}");
    assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert!(!html.contains("truncated"));
    assert!(render("C:\\x", &entries, true).contains("truncated"));
}

#[test]
fn index_entry_links_are_absolute_file_urls() {
    let dir = tempfile::tempdir().unwrap();
    let sub = dir.path().join("sub");
    std::fs::create_dir(&sub).unwrap();
    let entry = IndexEntry::from_path("sub".to_string(), &sub, true).unwrap();
    assert!(entry.href.starts_with("file:///"), "{}", entry.href);
    assert!(entry.href.ends_with("/sub/"), "{}", entry.href);
}

// ── 裁决 ────────────────────────────────────────────────────

struct Fixture {
    _workspace: tempfile::TempDir,
    _outside: tempfile::TempDir,
    root: PathBuf,
    outside_file: PathBuf,
    judge: RootJudge,
}

fn fixture() -> Fixture {
    let workspace = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let root = workspace.path().to_path_buf();
    std::fs::write(root.join("visible.txt"), "ok").unwrap();
    std::fs::create_dir(root.join("sub")).unwrap();
    std::fs::create_dir(root.join(PROTECTED_NAME)).unwrap();
    std::fs::write(root.join(PROTECTED_NAME).join("secret.json"), "{}").unwrap();
    let outside_file = outside.path().join("probe.txt");
    std::fs::write(&outside_file, "outside").unwrap();
    let judge = RootJudge::new(&root);
    Fixture {
        _workspace: workspace,
        _outside: outside,
        root,
        outside_file,
        judge,
    }
}

#[tokio::test]
async fn allowed_file_is_passed_through() {
    let f = fixture();
    let verdict = judge_url(&f.judge, THREAD, &url_of(&f.root.join("visible.txt"))).await;
    assert_eq!(verdict, FileVerdict::Allow);
}

#[tokio::test]
async fn outside_and_protected_files_are_denied_with_the_judge_reason() {
    let f = fixture();
    let outside = judge_url(&f.judge, THREAD, &url_of(&f.outside_file)).await;
    assert_eq!(outside, FileVerdict::Deny(OUTSIDE_REASON.to_string()));
    let secret = f.root.join(PROTECTED_NAME).join("secret.json");
    let protected = judge_url(&f.judge, THREAD, &url_of(&secret)).await;
    assert_eq!(protected, FileVerdict::Deny(PROTECTED_REASON.to_string()));
}

#[tokio::test]
async fn dot_dot_escapes_are_judged_after_resolution() {
    let f = fixture();
    let escape = format!("{}/../../probe.txt", url_of(&f.root.join("sub")));
    let verdict = judge_url(&f.judge, THREAD, &escape).await;
    assert!(matches!(verdict, FileVerdict::Deny(_)), "{verdict:?}");
}

#[tokio::test]
async fn malformed_and_non_file_urls_are_denied_before_the_judge() {
    let f = fixture();
    for raw in ["file://server/share/a.txt", "https://example.com/"] {
        match judge_url(&f.judge, THREAD, raw).await {
            FileVerdict::Deny(reason) => {
                assert!(reason.starts_with(ERROR_FILE_URL_REJECTED), "{reason}")
            }
            other => panic!("{raw} must be denied, got {other:?}"),
        }
    }
}

#[tokio::test]
async fn directory_gets_a_filtered_host_index() {
    let f = fixture();
    let FileVerdict::Index(html) = judge_url(&f.judge, THREAD, &url_of(&f.root)).await else {
        panic!("workspace directory must be served as an index");
    };
    assert!(html.contains("visible.txt"), "{html}");
    assert!(html.contains("sub/"), "{html}");
    assert!(
        !html.contains(PROTECTED_NAME),
        "protected child leaked: {html}"
    );
    let dirs_first = html.find("sub/").unwrap() < html.find("visible.txt").unwrap();
    assert!(dirs_first, "{html}");
}

#[tokio::test]
async fn protected_directory_itself_is_denied() {
    let f = fixture();
    let verdict = judge_url(&f.judge, THREAD, &url_of(&f.root.join(PROTECTED_NAME))).await;
    assert_eq!(verdict, FileVerdict::Deny(PROTECTED_REASON.to_string()));
}

#[tokio::test]
async fn unreadable_directory_fails_closed() {
    let f = fixture();
    let missing = f.root.join("missing");
    assert!(build_index(&f.judge, THREAD, &missing).await.is_err());
}

#[tokio::test]
async fn deny_all_judge_rejects_everything() {
    let f = fixture();
    let judge = deny_all();
    match judge_url(judge.as_ref(), THREAD, &url_of(&f.root.join("visible.txt"))).await {
        FileVerdict::Deny(reason) => assert!(reason.contains(DENY_ALL_REASON), "{reason}"),
        other => panic!("deny-all must deny, got {other:?}"),
    }
}
