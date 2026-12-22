//! 当前账号默认知识库 `<user_root>/KnowledgeBase` 的应用数据目录豁免（0.4.5 P0）。
//!
//! 只放行本账号、且知识库正用账号默认路径时的那一个目录；别的账号目录下的
//! `KnowledgeBase`、本账号 `user_root` 的其余部分照旧受应用数据目录保护。
use super::*;
use crate::storage::paths_ext::default_kb_path;

const DOC: &str = "doc.md";

/// 与 `guard_with_app_data_layout` 同一套布局，只把知识库换成调用方给的路径。
fn guard_with_kb(app_data: &Path, user_root: &Path, kb: &Path) -> FileSecurityGuard {
    std::fs::create_dir_all(kb).unwrap();
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = kb.to_path_buf();
    let mut guard = FileSecurityGuard::new(&config, user_root, &user_root.join("conversations"));
    guard.product_scope = crate::security::product_scope::ProductScope::from_roots(
        vec![FileSecurityGuard::norm(&app_data.join("bin"))],
        vec![(FileSecurityGuard::norm(app_data), ProductRootKind::AppData)],
    );
    guard.refresh_mode_grants();
    guard
}

fn command_for(path: &Path) -> String {
    format!("type {}", path.display())
        .to_ascii_lowercase()
        .replace('/', "\\")
}

#[test]
fn current_account_default_kb_is_exempt_from_app_data_protection() {
    let tmp = tempdir().expect("tempdir");
    // macOS tempdir 在 /var（→ /private/var）下，根不先规范化会与 scope 前缀失配（保护清单 §51）。
    let tmp_root = FileSecurityGuard::norm(tmp.path());
    let app_data = tmp_root.as_path();
    let user_root = app_data.join("users").join("abc");
    let kb = default_kb_path(&user_root);
    let guard = guard_with_kb(app_data, &user_root, &kb);
    let doc = FileSecurityGuard::norm(&kb.join(DOC));

    assert_eq!(guard.product_blocking_root(&doc), None);
    assert!(matches!(
        guard.classify_resolved_path_for_thread(&doc, None),
        PathDecision::Allow
    ));
    assert_eq!(
        guard.command_blocking_root(&command_for(&kb.join(DOC))),
        None
    );
}

#[test]
fn other_account_kb_and_rest_of_user_root_stay_protected() {
    let tmp = tempdir().expect("tempdir");
    // macOS tempdir 在 /var（→ /private/var）下，根不先规范化会与 scope 前缀失配（保护清单 §51）。
    let tmp_root = FileSecurityGuard::norm(tmp.path());
    let app_data = tmp_root.as_path();
    let user_root = app_data.join("users").join("abc");
    let other_kb = default_kb_path(&app_data.join("users").join("other"));
    std::fs::create_dir_all(&other_kb).unwrap();
    let guard = guard_with_kb(app_data, &user_root, &default_kb_path(&user_root));

    let other_doc = FileSecurityGuard::norm(&other_kb.join(DOC));
    assert!(
        guard.product_blocking_root(&other_doc).is_some(),
        "别的账号的知识库不放行"
    );
    assert!(matches!(
        guard.classify_resolved_path_for_thread(&other_doc, None),
        PathDecision::Deny
    ));
    assert!(guard
        .command_blocking_root(&command_for(&other_kb.join(DOC)))
        .is_some());

    for sibling in [user_root.join("user.db"), user_root.join("other").join("x")] {
        assert!(
            guard
                .product_blocking_root(&FileSecurityGuard::norm(&sibling))
                .is_some(),
            "{} 不在豁免范围",
            sibling.display()
        );
    }
}

/// 用户自选外部知识库时不豁免 `<user_root>/KnowledgeBase`：那里不再是知识库根。
#[test]
fn account_default_dir_is_not_exempt_when_kb_is_external() {
    let tmp = tempdir().expect("tempdir");
    // macOS tempdir 在 /var（→ /private/var）下，根不先规范化会与 scope 前缀失配（保护清单 §51）。
    let tmp_root = FileSecurityGuard::norm(tmp.path());
    let app_data = tmp_root.join("app");
    let user_root = app_data.join("users").join("abc");
    let external = tmp_root.join("external-kb");
    let guard = guard_with_kb(&app_data, &user_root, &external);

    let stale = FileSecurityGuard::norm(&default_kb_path(&user_root).join(DOC));
    assert!(guard.product_blocking_root(&stale).is_some());
    assert_eq!(guard.account_kb_exempt_dir(), None);
}
