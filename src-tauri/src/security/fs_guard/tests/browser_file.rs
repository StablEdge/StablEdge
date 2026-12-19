//! Agent 浏览器 `file://` 入口：与 text_file 读文件同一判定、同一文案，只多拒 terminal 日志子树。

use super::*;
use crate::agent_browser::file_access::{FileAccessJudge, ERROR_FILE_URL_REJECTED};
use crate::security::fs_guard::browser::{check_browser_file_url, FsGuardFileJudge};
use crate::terminal::constants::LOG_DIR_COMPONENTS;
use std::sync::Arc;
use tokio::sync::RwLock;

const THREAD: &str = "thread-browser";
const OUTSIDE_WORDING: &str = "outside allowed directories";
const PRIVATE_WORDING: &str = "inside a protected private data directory";

struct Layout {
    _tmp: tempfile::TempDir,
    _outside: tempfile::TempDir,
    root: PathBuf,
    page: PathBuf,
    secret: PathBuf,
    outside_file: PathBuf,
    guard: FileSecurityGuard,
}

fn layout() -> Layout {
    let tmp = tempdir().expect("tempdir");
    let outside = tempdir().expect("outside tempdir");
    let root = tmp.path().to_path_buf();
    let kb = root.join("kb");
    std::fs::create_dir_all(&kb).unwrap();
    let page = root.join("page.html");
    std::fs::write(&page, "<p>ok</p>").unwrap();
    let private = root.join(PRIVATE_DATA_DIR);
    std::fs::create_dir_all(&private).unwrap();
    let secret = private.join("config.json");
    std::fs::write(&secret, "{}").unwrap();
    let outside_file = outside.path().join("probe.txt");
    std::fs::write(&outside_file, "outside").unwrap();
    let guard = make_restricted_guard(&root, &kb, &root.join("conversations"));
    Layout {
        _tmp: tmp,
        _outside: outside,
        root,
        page,
        secret,
        outside_file,
        guard,
    }
}

fn s(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// 浏览器与 text_file 读通道被拒时的文案必须逐字相同。
fn assert_same_denial(guard: &FileSecurityGuard, path: &str, wording: &str) {
    let browser = guard
        .validate_browser_file_path(path, Some(THREAD))
        .expect_err("browser must deny")
        .to_string();
    let text_file = guard
        .validate_read_path_for_thread(path, Some(THREAD))
        .expect_err("text_file must deny")
        .to_string();
    assert_eq!(browser, text_file);
    assert!(browser.contains(wording), "{browser}");
}

#[test]
fn workspace_file_is_allowed_like_text_file() {
    let l = layout();
    let browser = l
        .guard
        .validate_browser_file_path(&s(&l.page), Some(THREAD))
        .unwrap();
    let text_file = l
        .guard
        .validate_read_path_for_thread(&s(&l.page), Some(THREAD))
        .unwrap();
    assert_eq!(browser, text_file);
}

#[test]
fn outside_and_private_paths_get_the_text_file_wording() {
    let l = layout();
    assert_same_denial(&l.guard, &s(&l.outside_file), OUTSIDE_WORDING);
    assert_same_denial(&l.guard, &s(&l.secret), PRIVATE_WORDING);
    assert_same_denial(
        &l.guard,
        &s(&l.root.join(PRIVATE_DATA_DIR)),
        PRIVATE_WORDING,
    );
}

/// 大小写不分、`\\?\` 免解析前缀都是 Windows 的形态：别的系统上 `.STABLEDGE` 是另一个名字，
/// 反斜杠开头的写法不是绝对路径（在 `device_namespace_and_unc_forms_are_rejected_before_judging` 里拒）。
#[cfg(windows)]
#[test]
fn case_variants_and_verbatim_prefixes_do_not_bypass_the_private_rule() {
    let l = layout();
    let upper = l.root.join(".STABLEDGE").join("config.json");
    assert_same_denial(&l.guard, &s(&upper), PRIVATE_WORDING);
    let verbatim = format!(r"\\?\{}", s(&l.secret));
    assert_same_denial(&l.guard, &verbatim, PRIVATE_WORDING);
}

/// 设备命名空间 / UNC 写法即使指向工作区内的文件也拒，且在判定（canonicalize）之前拒。
#[test]
fn device_namespace_and_unc_forms_are_rejected_before_judging() {
    let l = layout();
    for raw in [
        format!(r"\\.\{}", s(&l.page)),
        r"\\.\pipe\stabledge-probe".to_string(),
        r"\\?\UNC\server\share\a.txt".to_string(),
        r"\\server\share\a.txt".to_string(),
    ] {
        let err = l
            .guard
            .validate_browser_file_path(&raw, Some(THREAD))
            .expect_err("device / UNC forms must be denied")
            .to_string();
        assert!(err.contains(ERROR_FILE_URL_REJECTED), "{raw}: {err}");
    }
}

#[test]
fn dot_dot_is_rejected_outright() {
    let l = layout();
    let escape = l
        .root
        .join("kb")
        .join("..")
        .join(PRIVATE_DATA_DIR)
        .join("config.json");
    assert!(l
        .guard
        .validate_browser_file_path(&s(&escape), Some(THREAD))
        .is_err());
}

/// 建目录联接；环境不允许（权限、文件系统）时返回 `false`，用例跳过。
fn make_junction(link: &Path, target: &Path) -> bool {
    std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

#[test]
fn junctions_are_judged_by_their_real_target() {
    let l = layout();
    let to_outside = l.root.join("to-outside");
    let to_private = l.root.join("to-private");
    if !make_junction(&to_outside, l.outside_file.parent().unwrap())
        || !make_junction(&to_private, &l.root.join(PRIVATE_DATA_DIR))
    {
        eprintln!("junctions_are_judged_by_their_real_target: mklink /J unavailable, skipping");
        return;
    }
    assert_same_denial(&l.guard, &s(&to_outside.join("probe.txt")), OUTSIDE_WORDING);
    assert_same_denial(
        &l.guard,
        &s(&to_private.join("config.json")),
        PRIVATE_WORDING,
    );
}

/// 没有联接的系统上对应的是符号链接：同样按它真正指向的地方判。
#[cfg(unix)]
#[test]
fn symlinks_are_judged_by_their_real_target() {
    use std::os::unix::fs::symlink;

    let l = layout();
    let to_outside = l.root.join("to-outside");
    let to_private = l.root.join("to-private");
    let outside_dir = l.outside_file.parent().unwrap();
    let private_dir = l.root.join(PRIVATE_DATA_DIR);
    symlink(outside_dir, &to_outside).unwrap();
    symlink(&private_dir, &to_private).unwrap();
    assert_same_denial(&l.guard, &s(&to_outside.join("probe.txt")), OUTSIDE_WORDING);
    assert_same_denial(
        &l.guard,
        &s(&to_private.join("config.json")),
        PRIVATE_WORDING,
    );
}

#[test]
fn terminal_log_subtree_is_readable_by_text_file_but_not_by_the_browser() {
    let l = layout();
    let project = l.root.join("projects").join("proj");
    let dir = LOG_DIR_COMPONENTS
        .iter()
        .fold(project, |dir, seg| dir.join(seg));
    std::fs::create_dir_all(&dir).unwrap();
    let log = dir.join("oneshot-call_1.txt");
    std::fs::write(&log, "token=secret\n").unwrap();
    assert!(l
        .guard
        .validate_read_path_for_thread(&s(&log), Some(THREAD))
        .is_ok());
    let err = l
        .guard
        .validate_browser_file_path(&s(&log), Some(THREAD))
        .expect_err("browser cannot redact logs, so it must not open them")
        .to_string();
    assert!(err.contains(PRIVATE_WORDING), "{err}");
}

fn url_of(path: &Path) -> String {
    ::url::Url::from_file_path(path).unwrap().to_string()
}

#[tokio::test]
async fn entry_check_parses_the_url_then_reuses_the_guard() {
    let l = layout();
    let page = url_of(&l.page);
    let outside = url_of(&l.outside_file);
    let lock = RwLock::new(l.guard);
    assert!(check_browser_file_url(&lock, THREAD, &page).await.is_ok());
    let err = check_browser_file_url(&lock, THREAD, &outside)
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains(OUTSIDE_WORDING), "{err}");
    for raw in [
        "file://server/share/a.txt",
        "file:///C:/dir%5c..%5csecret.txt",
    ] {
        let err = check_browser_file_url(&lock, THREAD, raw)
            .await
            .unwrap_err()
            .to_string();
        assert!(err.contains(ERROR_FILE_URL_REJECTED), "{raw}: {err}");
    }
}

#[tokio::test]
async fn fs_guard_judge_returns_the_same_wording() {
    let l = layout();
    let secret = l.secret.clone();
    let page = l.page.clone();
    let expected = l
        .guard
        .validate_read_path_for_thread(&s(&secret), Some(THREAD))
        .unwrap_err()
        .to_string();
    let judge = FsGuardFileJudge::new(Arc::new(RwLock::new(l.guard)));
    assert_eq!(judge.check(THREAD, &secret).await.unwrap_err(), expected);
    assert!(judge.check(THREAD, &page).await.is_ok());
}
