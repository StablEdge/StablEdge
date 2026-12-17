//! 0.4.5 P0 知识库按账号隔离：旧整机共享默认路径的加载映射、目录创建与保存拒绝。
//!
//! 旧共享路径只当字符串用（落库、比较），用例不读写真实主目录；所有目录都建在临时目录里。

use super::kb::LEGACY_SHARED_KB_TARGET_REJECTED;
use super::*;
use crate::storage::paths_ext::legacy_shared_kb_path;
use tempfile::tempdir;

/// 旧共享路径的书写变体：原样、末尾分隔符；Windows 上再加大小写、正斜杠和 `\\?\` 前缀。
fn legacy_variants() -> Vec<String> {
    let text = legacy_shared_kb_path().to_string_lossy().into_owned();
    let mut variants = vec![text.clone(), format!("{text}{}", std::path::MAIN_SEPARATOR)];
    if cfg!(windows) {
        variants.push(text.to_uppercase());
        variants.push(text.to_lowercase());
        variants.push(text.replace('\\', "/"));
        variants.push(format!("{}/", text.replace('\\', "/")));
        variants.push(format!(r"\\?\{text}"));
    }
    variants
}

fn persist_kb(user_root: &std::path::Path, kb: &str, setup_completed: bool) {
    let mut cfg = UserConfig::default_config(user_root);
    cfg.knowledge_base_path = PathBuf::from(kb);
    cfg.setup_completed = setup_completed;
    cfg.save(user_root).expect("save");
}

#[test]
fn persisted_legacy_shared_path_loads_as_account_default() {
    for variant in legacy_variants() {
        let tmp = tempdir().unwrap();
        persist_kb(tmp.path(), &variant, true);

        let loaded = UserConfig::load_strict(tmp.path()).expect("load");
        assert_eq!(
            loaded.knowledge_base_path,
            UserConfig::default_kb_path(tmp.path()),
            "{variant} 应映射到账号默认路径"
        );
        assert!(loaded.setup_completed);
        assert_eq!(
            UserConfig::load(tmp.path()).knowledge_base_path,
            UserConfig::default_kb_path(tmp.path())
        );
    }
}

#[test]
fn legacy_preferences_json_with_shared_path_imports_as_account_default() {
    let tmp = tempdir().unwrap();
    let mut legacy = UserConfig::default_config(tmp.path());
    legacy.knowledge_base_path = legacy_shared_kb_path();
    legacy.setup_completed = true;
    std::fs::write(
        UserConfig::preferences_file(tmp.path()),
        serde_json::to_string_pretty(&legacy).unwrap(),
    )
    .unwrap();

    let loaded = UserConfig::load_strict(tmp.path()).expect("load");
    assert_eq!(
        loaded.knowledge_base_path,
        UserConfig::default_kb_path(tmp.path())
    );
}

#[test]
fn two_accounts_with_the_legacy_value_load_to_different_directories() {
    let (a, b) = (tempdir().unwrap(), tempdir().unwrap());
    let legacy = legacy_shared_kb_path().to_string_lossy().into_owned();
    persist_kb(a.path(), &legacy, true);
    persist_kb(b.path(), &legacy, true);

    let kb_a = UserConfig::load(a.path()).knowledge_base_path;
    let kb_b = UserConfig::load(b.path()).knowledge_base_path;
    assert_ne!(kb_a, kb_b);
    assert!(kb_a.starts_with(a.path()));
    assert!(kb_b.starts_with(b.path()));
}

#[test]
fn user_chosen_external_path_is_kept_on_load() {
    let tmp = tempdir().unwrap();
    let external = tmp
        .path()
        .join("external-volume")
        .join("StablEdge")
        .join("KnowledgeBase");
    let user_root = tmp.path().join("user");
    persist_kb(&user_root, &external.to_string_lossy(), true);

    let loaded = UserConfig::load(&user_root);
    assert_eq!(loaded.knowledge_base_path, external);
    assert!(!loaded.uses_account_default_kb(&user_root));
}

#[test]
fn remapped_account_default_is_created_even_after_setup_completed() {
    let tmp = tempdir().unwrap();
    persist_kb(tmp.path(), &legacy_shared_kb_path().to_string_lossy(), true);
    let loaded = UserConfig::load_strict(tmp.path()).expect("load");
    let account_default = UserConfig::default_kb_path(tmp.path());
    assert!(!account_default.exists());

    loaded
        .ensure_directories(tmp.path())
        .expect("account default may be bootstrapped");
    assert!(account_default.is_dir());
}

#[test]
fn unavailable_external_path_still_fails_closed_after_setup() {
    let tmp = tempdir().unwrap();
    let missing = tmp.path().join("offline").join("kb");
    let mut cfg = UserConfig::default_config(tmp.path());
    cfg.knowledge_base_path = missing.clone();
    cfg.setup_completed = true;

    let error = cfg.ensure_directories(tmp.path()).unwrap_err();
    assert!(error.starts_with("KNOWLEDGE_BASE_UNAVAILABLE:"));
    assert!(!missing.exists());
}

#[test]
fn another_accounts_default_is_treated_as_external() {
    let (mine, other) = (tempdir().unwrap(), tempdir().unwrap());
    let mut cfg = UserConfig::default_config(mine.path());
    cfg.knowledge_base_path = UserConfig::default_kb_path(other.path());

    let error = cfg.ensure_directories(mine.path()).unwrap_err();
    assert!(error.starts_with("KNOWLEDGE_BASE_UNAVAILABLE:"));
    assert!(!UserConfig::default_kb_path(other.path()).exists());
}

#[test]
fn save_and_migrate_target_rejects_legacy_shared_path_variants() {
    for variant in legacy_variants() {
        assert_eq!(
            reject_legacy_shared_kb_target(std::path::Path::new(&variant)),
            Err(LEGACY_SHARED_KB_TARGET_REJECTED),
            "{variant} 应被拒绝"
        );
    }
}

/// 一次性说明的宿主判断：旧共享目录用临时目录模拟，不碰真实主目录。
#[test]
fn legacy_notice_requires_account_default_and_non_empty_legacy_dir() {
    let tmp = tempdir().unwrap();
    let user_root = tmp.path().join("user");
    let legacy_dir = tmp
        .path()
        .join("home")
        .join("StablEdge")
        .join("KnowledgeBase");
    let account = UserConfig::default_config(&user_root);

    assert!(
        !account.should_notice_legacy_shared_kb(&user_root, &legacy_dir),
        "旧目录不存在时不提示"
    );
    std::fs::create_dir_all(&legacy_dir).unwrap();
    assert!(
        !account.should_notice_legacy_shared_kb(&user_root, &legacy_dir),
        "旧目录为空时不提示"
    );
    std::fs::write(legacy_dir.join("note.md"), b"x").unwrap();
    assert!(account.should_notice_legacy_shared_kb(&user_root, &legacy_dir));

    let mut external = account.clone();
    external.knowledge_base_path = tmp.path().join("external-kb");
    assert!(
        !external.should_notice_legacy_shared_kb(&user_root, &legacy_dir),
        "自选外部路径时不提示"
    );
}

/// 旧目录里只有子目录也算"非空"；指向文件而不是目录时不算存在。
#[test]
fn legacy_notice_presence_counts_any_entry_but_not_a_plain_file() {
    let tmp = tempdir().unwrap();
    let user_root = tmp.path().join("user");
    let account = UserConfig::default_config(&user_root);
    let legacy_dir = tmp.path().join("legacy");
    std::fs::create_dir_all(legacy_dir.join("sub")).unwrap();
    assert!(account.should_notice_legacy_shared_kb(&user_root, &legacy_dir));

    let plain_file = tmp.path().join("legacy-file");
    std::fs::write(&plain_file, b"x").unwrap();
    assert!(!account.should_notice_legacy_shared_kb(&user_root, &plain_file));
}

#[test]
fn save_and_migrate_target_accepts_other_paths() {
    let tmp = tempdir().unwrap();
    let legacy = legacy_shared_kb_path();
    let accepted = [
        UserConfig::default_kb_path(tmp.path()),
        tmp.path()
            .join("D-drive")
            .join("StablEdge")
            .join("KnowledgeBase"),
        legacy.join("nested"),
        legacy.with_file_name("KnowledgeBase-2"),
    ];
    for path in accepted {
        assert_eq!(
            reject_legacy_shared_kb_target(&path),
            Ok(()),
            "{} 不应被拒绝",
            path.display()
        );
    }
}
