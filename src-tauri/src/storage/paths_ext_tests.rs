//! 知识库默认路径与旧共享路径识别的用例；只用临时目录，不碰真实主目录。

use super::*;
use tempfile::tempdir;

fn sample_user_root(base: &Path, tenant: &str, user: &str) -> PathBuf {
    base.join("tenants").join(tenant).join("users").join(user)
}

#[test]
fn default_kb_path_lives_under_the_account_user_root() {
    let tmp = tempdir().unwrap();
    let user_root = sample_user_root(tmp.path(), "tenant-a", "user-a");
    let kb = default_kb_path(&user_root);
    assert_eq!(kb, user_root.join(KNOWLEDGE_BASE_DIR));
    assert!(kb.starts_with(&user_root));
}

#[test]
fn different_accounts_get_different_default_kb_paths() {
    let tmp = tempdir().unwrap();
    let a = default_kb_path(&sample_user_root(tmp.path(), "tenant-a", "user-a"));
    let b = default_kb_path(&sample_user_root(tmp.path(), "tenant-b", "user-b"));
    let same_tenant = default_kb_path(&sample_user_root(tmp.path(), "tenant-a", "user-b"));
    assert_ne!(a, b);
    assert_ne!(a, same_tenant);
    assert!(!paths_equivalent(&a, &b));
}

#[test]
fn legacy_shared_path_is_home_stabledge_knowledge_base() {
    let home = tempdir().unwrap();
    assert_eq!(
        legacy_shared_kb_path_under(home.path()),
        home.path()
            .join(STABLEDGE_HOME_DIR)
            .join(KNOWLEDGE_BASE_DIR)
    );
}

#[test]
fn legacy_shared_path_match_ignores_trailing_and_repeated_separators() {
    let home = tempdir().unwrap();
    let legacy = legacy_shared_kb_path_under(home.path());
    let text = legacy.to_string_lossy().into_owned();
    let sep = std::path::MAIN_SEPARATOR;
    assert!(is_legacy_shared_kb_path(&legacy, home.path()));
    assert!(is_legacy_shared_kb_path(
        Path::new(&format!("{text}{sep}")),
        home.path()
    ));
    let doubled = text.replace(
        &format!("{sep}{KNOWLEDGE_BASE_DIR}"),
        &format!("{sep}{sep}{KNOWLEDGE_BASE_DIR}"),
    );
    assert!(is_legacy_shared_kb_path(Path::new(&doubled), home.path()));
    assert!(!is_legacy_shared_kb_path(
        &legacy.join("nested"),
        home.path()
    ));
    assert!(!is_legacy_shared_kb_path(
        &home
            .path()
            .join(STABLEDGE_HOME_DIR)
            .join("KnowledgeBase-copy"),
        home.path()
    ));
}

#[cfg(windows)]
#[test]
fn legacy_shared_path_match_ignores_case_separators_and_verbatim_prefix_on_windows() {
    let home = tempdir().unwrap();
    let text = legacy_shared_kb_path_under(home.path())
        .to_string_lossy()
        .into_owned();
    let variants = [
        text.to_uppercase(),
        text.to_lowercase(),
        text.replace('\\', "/"),
        format!("{}/", text.replace('\\', "/")),
        format!(r"{text}\"),
        format!(r"\\?\{text}"),
    ];
    for variant in variants {
        assert!(
            is_legacy_shared_kb_path(Path::new(&variant), home.path()),
            "{variant} 应识别为旧共享路径"
        );
    }
}

#[test]
fn path_within_compares_whole_segments() {
    let tmp = tempdir().unwrap();
    let base = tmp.path().join("kb");
    assert!(path_within(&base, &base));
    assert!(path_within(&base.join("doc.md"), &base));
    assert!(!path_within(&tmp.path().join("kb-extra"), &base));
    assert!(!path_within(tmp.path(), &base));
}

#[test]
fn legacy_presence_requires_an_existing_non_empty_directory() {
    let home = tempdir().unwrap();
    let legacy = legacy_shared_kb_path_under(home.path());
    assert!(!legacy_shared_kb_present_at(&legacy), "不存在时不算");
    std::fs::create_dir_all(&legacy).unwrap();
    assert!(!legacy_shared_kb_present_at(&legacy), "空目录不算");
    std::fs::write(legacy.join("note.md"), b"x").unwrap();
    assert!(legacy_shared_kb_present_at(&legacy));
}
