use super::*;
use stabledge_storage_locator::{tenant_user_root, DEFAULT_TENANT_ID};

const SAMPLE_USER_HASH: &str = "0123456789abcdef";
const INTERNAL_CHANNEL: &str = "internal";

fn gate<'a>(debug: bool, channel: Option<&'a str>, marker: Option<&'a str>) -> OverrideGate<'a> {
    OverrideGate {
        debug_build: debug,
        build_channel: channel,
        e2e_marker: marker,
    }
}

fn dev_gate() -> OverrideGate<'static> {
    gate(true, None, None)
}

fn os(path: &Path) -> Option<&OsStr> {
    Some(path.as_os_str())
}

#[test]
fn unset_variable_keeps_system_root_in_every_build() {
    for g in [dev_gate(), gate(false, Some(CHANNEL_RELEASE), None)] {
        assert_eq!(resolve(g, None), Resolution::Default);
    }
    assert_eq!(
        DataRoot::from_resolution(Resolution::Default).unwrap(),
        DataRoot::system()
    );
}

#[test]
fn release_build_ignores_override_without_validating_value() {
    let tmp = tempfile::tempdir().unwrap();
    for channel in [None, Some(CHANNEL_DEV), Some(CHANNEL_RELEASE)] {
        let g = gate(false, channel, Some(E2E_MARKER_ON));
        assert!(matches!(
            resolve(g, os(tmp.path())),
            Resolution::Rejected(_)
        ));
        // 值不合法也只是忽略，不会让正式包启动失败。
        assert!(matches!(
            resolve(g, Some(OsStr::new(""))),
            Resolution::Rejected(_)
        ));
    }
}

#[test]
fn release_channel_rejects_override_even_in_debug_build_with_marker() {
    let tmp = tempfile::tempdir().unwrap();
    let g = gate(true, Some(CHANNEL_RELEASE), Some(E2E_MARKER_ON));
    assert!(matches!(
        resolve(g, os(tmp.path())),
        Resolution::Rejected(_)
    ));
}

#[test]
fn non_dev_channel_needs_e2e_marker() {
    let tmp = tempfile::tempdir().unwrap();
    let without = gate(true, Some(INTERNAL_CHANNEL), None);
    assert!(matches!(
        resolve(without, os(tmp.path())),
        Resolution::Rejected(_)
    ));
    let with = gate(true, Some(INTERNAL_CHANNEL), Some(E2E_MARKER_ON));
    assert_eq!(
        resolve(with, os(tmp.path())),
        Resolution::Override(tmp.path().to_path_buf())
    );
}

#[test]
fn rejected_override_falls_back_to_system_root_and_keyring() {
    let root = DataRoot::from_resolution(Resolution::Rejected("x")).unwrap();
    assert_eq!(root.config_dir, DataRoot::system().config_dir);
    assert_eq!(root.keyring_service, KEYRING_SERVICE);
    assert!(root.e2e_base.is_none());
    assert_eq!(root.rejected, Some("x"));
}

#[test]
fn dev_debug_build_accepts_existing_or_creatable_directory() {
    let tmp = tempfile::tempdir().unwrap();
    assert_eq!(
        resolve(dev_gate(), os(tmp.path())),
        Resolution::Override(tmp.path().to_path_buf())
    );
    let fresh = tmp.path().join("not-created-yet");
    let resolved = resolve(dev_gate(), os(&fresh));
    assert_eq!(resolved, Resolution::Override(fresh));
    let explicit_dev = gate(true, Some(CHANNEL_DEV), None);
    assert!(matches!(
        resolve(explicit_dev, os(tmp.path())),
        Resolution::Override(_)
    ));
}

#[test]
fn empty_value_is_invalid() {
    for raw in ["", "   "] {
        let result = resolve(dev_gate(), Some(OsStr::new(raw)));
        assert!(matches!(result, Resolution::Invalid(_)), "{raw:?}");
        assert!(DataRoot::from_resolution(result).is_err());
    }
}

#[test]
fn relative_path_is_invalid() {
    let result = resolve(dev_gate(), Some(OsStr::new("relative/e2e-data")));
    assert!(matches!(result, Resolution::Invalid(ref d) if d.contains("绝对路径")));
}

#[test]
fn missing_parent_directory_is_invalid() {
    let tmp = tempfile::tempdir().unwrap();
    let nested = tmp.path().join("missing-parent").join("e2e-data");
    let result = resolve(dev_gate(), os(&nested));
    assert!(matches!(result, Resolution::Invalid(ref d) if d.contains("上级目录不存在")));
}

#[test]
fn file_target_and_filesystem_root_are_invalid() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("a-file");
    std::fs::write(&file, b"x").unwrap();
    assert!(matches!(
        resolve(dev_gate(), os(&file)),
        Resolution::Invalid(_)
    ));
    let fs_root = tmp.path().ancestors().last().unwrap();
    assert!(matches!(
        resolve(dev_gate(), os(fs_root)),
        Resolution::Invalid(_)
    ));
}

#[test]
fn e2e_override_derives_every_path_under_temp_base() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path();
    let root = DataRoot::from_resolution(resolve(dev_gate(), os(base))).unwrap();

    let logs_dir = root.config_dir.join(crate::crash::paths::LOGS);
    assert_eq!(root.config_dir, base.join(DATA_DIR_NAME));
    assert_eq!(logs_dir, base.join(DATA_DIR_NAME).join("logs"));
    let user_root = tenant_user_root(&root.config_dir, DEFAULT_TENANT_ID, SAMPLE_USER_HASH);
    let home = root.user_home.clone().unwrap();
    let derived = [
        root.config_dir.clone(),
        logs_dir.join(crate::crash::paths::CRASH),
        crate::storage::paths_ext::default_kb_path(&user_root),
        user_root,
        crate::storage::paths_ext::legacy_shared_kb_path_under(&home),
        crate::storage::paths_ext::projects_home_under(&home),
        root.local_app_dir().unwrap(),
        root.skill_snapshot_base().unwrap(),
        root.sandbox_tmp_base().unwrap(),
    ];
    for path in derived {
        assert!(path.starts_with(base), "{} 不在临时目录下", path.display());
    }
    assert_eq!(root.keyring_service, E2E_KEYRING_SERVICE);
    assert_ne!(root.keyring_service, KEYRING_SERVICE);
}

#[test]
fn e2e_override_still_protects_the_real_app_data_root() {
    let tmp = tempfile::tempdir().unwrap();
    let roots = DataRoot::e2e(tmp.path()).protected_app_data_roots();
    assert!(roots.contains(&tmp.path().join(DATA_DIR_NAME)));
    assert!(roots.contains(&stabledge_storage_locator::default_config_dir()));
    let system = DataRoot::system();
    assert!(roots.contains(&system.skill_snapshot_base().unwrap()));
    assert!(roots.contains(&system.credentials_dir().unwrap()));
    let mut expected = vec![stabledge_storage_locator::default_config_dir()];
    expected.extend(system.skill_snapshot_base());
    expected.extend(system.credentials_dir());
    if cfg!(target_os = "linux") {
        expected.extend(system.sandbox_tmp_base());
    }
    assert_eq!(system.protected_app_data_roots(), expected);
    // 覆盖生效时，正式的那几处一项不少地跟在覆盖目录自己的后面。
    assert!(roots.ends_with(&expected), "{roots:?}");
}

/// Skill 快照基目录（Q-94）：在本机应用目录下、不在数据根（因而不在任何 user_root）下，目录名随
/// `DATA_DIR_NAME`（内部版换名）；它本身也在产品目录保护里，且排在数据根之后。
#[test]
fn skill_snapshot_base_is_local_and_outside_the_data_root() {
    let tmp = tempfile::tempdir().unwrap();
    let root = DataRoot::e2e(tmp.path());
    let local = root.local_app_dir().unwrap();
    assert_eq!(local, tmp.path().join(E2E_LOCAL_DIR).join(DATA_DIR_NAME));
    let base = root.skill_snapshot_base().unwrap();
    assert_eq!(base, local.join(SKILL_SNAPSHOT_DIR));
    assert!(!base.starts_with(&root.config_dir));
    let roots = root.protected_app_data_roots();
    assert_eq!(roots.first(), Some(&root.config_dir));
    assert!(roots.contains(&base));
    // 文件凭据库（SSH / WinRM 登录时的明文凭据）也在产品目录保护里（隐私审查 P1-1）。
    let credentials = root.credentials_dir().unwrap();
    assert_eq!(credentials, local.join(protected_roots::CREDENTIALS_DIR));
    assert!(roots.contains(&credentials));
    let system = DataRoot::system();
    if let Some(local) = dirs::data_local_dir() {
        assert_eq!(system.local_app_dir(), Some(local.join(DATA_DIR_NAME)));
    }
}

/// Linux 上 Skill 脚本调用的临时目录：在本机应用目录下，与快照基目录并列，不在数据根下，所以要单独列进
/// 产品目录保护（数据根和快照基目录都盖不到它）。
#[test]
fn sandbox_tmp_base_is_local_and_covered_by_no_other_root() {
    let tmp = tempfile::tempdir().unwrap();
    let root = DataRoot::e2e(tmp.path());
    let base = root.sandbox_tmp_base().unwrap();
    assert_eq!(base, root.local_app_dir().unwrap().join(SANDBOX_TMP_DIR));
    assert_ne!(Some(&base), root.skill_snapshot_base().as_ref());
    assert!(!base.starts_with(&root.config_dir));
    for other in root.protected_app_data_roots() {
        assert!(
            other == base || !base.starts_with(&other),
            "{}",
            other.display()
        );
    }
}

/// 调用临时目录的基目录只在 Linux 上进产品目录保护，排在数据根之后（第一项必须还是数据根）；别的平台
/// 不用这个目录，名单不变。
#[test]
fn sandbox_tmp_base_is_a_protected_root_on_linux_only() {
    let tmp = tempfile::tempdir().unwrap();
    let root = DataRoot::e2e(tmp.path());
    let base = root.sandbox_tmp_base().unwrap();
    let roots = root.protected_app_data_roots();
    assert_eq!(roots.first(), Some(&root.config_dir));
    assert_eq!(roots.contains(&base), cfg!(target_os = "linux"));
    let system_base = DataRoot::system().sandbox_tmp_base();
    if let Some(system_base) = system_base {
        assert_eq!(roots.contains(&system_base), cfg!(target_os = "linux"));
    }
}

#[test]
fn system_root_matches_storage_locator() {
    let root = DataRoot::system();
    assert_eq!(
        root.config_dir,
        stabledge_storage_locator::default_config_dir()
    );
    assert_eq!(root.user_home, dirs::home_dir());
    assert_eq!(root.keyring_service, KEYRING_SERVICE);
}

/// 0.4.5 起默认知识库按账号落在 `<user_root>/KnowledgeBase`；`~/StablEdge/KnowledgeBase`
/// 只作为旧整机共享路径用于识别，不再是任何账号的默认值。
#[test]
fn default_kb_is_per_account_and_projects_home_unchanged_without_override() {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    assert_eq!(
        crate::storage::paths_ext::legacy_shared_kb_path_under(&home),
        home.join(crate::product::PRODUCT_DIR).join("KnowledgeBase")
    );
    let user_root = tenant_user_root(
        &stabledge_storage_locator::default_config_dir(),
        DEFAULT_TENANT_ID,
        SAMPLE_USER_HASH,
    );
    assert_eq!(
        crate::security::UserConfig::default_kb_path(&user_root),
        user_root.join("KnowledgeBase")
    );
    assert_eq!(
        crate::security::UserConfig::default_kb_path(&user_root),
        crate::storage::paths_ext::default_kb_path(&user_root)
    );
    assert_eq!(
        crate::storage::paths_ext::projects_home_under(&home),
        home.join(crate::product::PRODUCT_DIR).join("Projects")
    );
}
