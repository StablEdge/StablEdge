//! 启动装配的 file 判定器：有 fs_guard 走 text_file 同一判定，拿不到时一律拒绝。

use super::file_judge_for;
use crate::agent_browser::file_access::verdict::{judge_url, FileVerdict};
use crate::agent_browser::file_access::DENY_ALL_REASON;
use crate::security::user_config::{AccessScope, UserConfig};
use crate::security::FileSecurityGuard;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::RwLock;
use url::Url;

const THREAD: &str = "thread-startup";
/// 与 text_file 越界被拒时的文案片段（fs_guard 判定器生效的证据）。
const OUTSIDE_WORDING: &str = "outside allowed directories";

fn url_of(path: &Path) -> String {
    Url::from_file_path(path).expect("file url").to_string()
}

/// Restricted 口径：只放行 user_root 及其下的 kb / projects。
fn restricted_guard(user_root: &Path) -> Arc<RwLock<FileSecurityGuard>> {
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = user_root.join("kb");
    config.workspace_paths = Vec::new();
    std::fs::create_dir_all(&config.knowledge_base_path).unwrap();
    let mut guard = FileSecurityGuard::new(&config, user_root, &user_root.join("conversations"));
    guard.set_workspace_runtime(user_root.join("projects"), None, true);
    Arc::new(RwLock::new(guard))
}

#[tokio::test]
async fn missing_fs_guard_denies_file_requests_even_inside_user_root() {
    let root = tempfile::tempdir().unwrap();
    let page = root.path().join("page.html");
    std::fs::write(&page, "<p>ok</p>").unwrap();
    let judge = file_judge_for(None);
    match judge_url(judge.as_ref(), THREAD, &url_of(&page)).await {
        FileVerdict::Deny(reason) => assert!(reason.contains(DENY_ALL_REASON), "{reason}"),
        other => panic!("no fs_guard must deny every file:// request, got {other:?}"),
    }
}

#[tokio::test]
async fn present_fs_guard_judges_with_text_file_rules() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let page = root.path().join("page.html");
    std::fs::write(&page, "<p>ok</p>").unwrap();
    let outside_file = outside.path().join("probe.txt");
    std::fs::write(&outside_file, "outside").unwrap();
    let fs_guard = restricted_guard(root.path());
    let judge = file_judge_for(Some(&fs_guard));

    assert_eq!(
        judge_url(judge.as_ref(), THREAD, &url_of(&page)).await,
        FileVerdict::Allow
    );
    match judge_url(judge.as_ref(), THREAD, &url_of(&outside_file)).await {
        FileVerdict::Deny(reason) => {
            assert!(reason.contains(OUTSIDE_WORDING), "{reason}");
            assert!(!reason.contains(DENY_ALL_REASON), "{reason}");
        }
        other => panic!("outside path must be denied by fs_guard, got {other:?}"),
    }
}
