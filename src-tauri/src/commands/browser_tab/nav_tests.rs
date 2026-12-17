//! 页内跳转 scope 闸门（根因 M）与「导航 or 强制刷新」判定（根因 H / N）的纯函数回归。

use super::helpers::{check_file_url_in_scope, navigation_target_in_scope};
use super::reload::should_force_reload;
use crate::security::user_config::{AccessScope, UserConfig};
use crate::security::FileSecurityGuard;
use std::path::Path;
use url::Url;

/// Restricted 口径的守卫：只放行 user_root / kb / projects_home 与激活工作区。
pub(super) fn restricted_guard(user_root: &Path, workspace: &Path) -> FileSecurityGuard {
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

#[test]
fn file_scope_check_allows_workspace_rejects_outside_and_ignores_remote() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let user_root = root.path().join("user");
    let workspace = root.path().join("ws");
    std::fs::create_dir_all(&workspace).unwrap();
    let inside_file = workspace.join("index.html");
    std::fs::write(&inside_file, "<h1>ok</h1>").unwrap();
    let outside_file = outside.path().join("secret.html");
    std::fs::write(&outside_file, "<h1>no</h1>").unwrap();
    let guard = restricted_guard(&user_root, &workspace);
    let lock = tokio::sync::RwLock::new(restricted_guard(&user_root, &workspace));

    let inside = Url::from_file_path(&inside_file).unwrap();
    assert!(check_file_url_in_scope(&guard, &inside).is_ok());
    assert!(navigation_target_in_scope("t", "tab", &lock, &inside));

    let escaped = Url::from_file_path(&outside_file).unwrap();
    assert!(check_file_url_in_scope(&guard, &escaped).is_err());
    assert!(!navigation_target_in_scope("t", "tab", &lock, &escaped));

    for raw in ["https://example.com/a", "about:blank", "data:text/html,x"] {
        let remote = Url::parse(raw).unwrap();
        assert!(check_file_url_in_scope(&guard, &remote).is_ok());
        assert!(navigation_target_in_scope("t", "tab", &lock, &remote));
    }
}

#[test]
fn navigation_scope_gate_fails_closed_while_guard_is_written() {
    let root = tempfile::tempdir().unwrap();
    let workspace = root.path().join("ws");
    std::fs::create_dir_all(&workspace).unwrap();
    let inside_file = workspace.join("index.html");
    std::fs::write(&inside_file, "x").unwrap();
    let lock = tokio::sync::RwLock::new(restricted_guard(&root.path().join("user"), &workspace));
    let _writer = lock.try_write().unwrap();
    let inside = Url::from_file_path(&inside_file).unwrap();
    assert!(!navigation_target_in_scope("t", "tab", &lock, &inside));
    // 非 file 目标不取锁，写锁期间照常放行。
    let remote = Url::parse("https://example.com/").unwrap();
    assert!(navigation_target_in_scope("t", "tab", &lock, &remote));
}

#[test]
fn force_reload_only_when_url_is_exactly_current() {
    let current = Url::parse("https://example.com/page?q=1#top").unwrap();
    let same = Url::parse("https://example.com/page?q=1#top").unwrap();
    assert!(should_force_reload(Some(&current), &same));

    let other_fragment = Url::parse("https://example.com/page?q=1#bottom").unwrap();
    assert!(!should_force_reload(Some(&current), &other_fragment));
    let no_fragment = Url::parse("https://example.com/page?q=1").unwrap();
    assert!(!should_force_reload(Some(&current), &no_fragment));
    let different = Url::parse("https://other.example/").unwrap();
    assert!(!should_force_reload(Some(&current), &different));
    // 取不到当前 URL 时保守地走导航。
    assert!(!should_force_reload(None, &same));
}
