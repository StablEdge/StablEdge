use super::*;
use std::path::{Path, PathBuf};

fn test_service(root: &Path) -> SkillInstallService {
    let user_root = root.join("old-user");
    SkillInstallService::new(
        root.join("config"),
        "old-hash".to_string(),
        user_root.clone(),
        user_root.join("skills"),
        user_root.join("cache"),
        Arc::new(RwLock::new(None)),
        Arc::new(|_| {}),
    )
}

/// 校验请求钉在当前 sidecar 代际上；没有 sidecar 就不发请求。
#[tokio::test]
async fn sidecar_generation_follows_the_shared_holder() {
    let temp = tempfile::tempdir().unwrap();
    let service = test_service(temp.path());
    assert!(matches!(
        service.sidecar_generation().await,
        Err(SkillInstallError::SidecarUnavailable)
    ));
    const GENERATION: u64 = 3;
    *service.sidecar_generation.write().await = Some(GENERATION);
    assert_eq!(service.sidecar_generation().await.unwrap(), GENERATION);
}

#[test]
fn external_skill_locations_cover_supported_agent_conventions() {
    let home = Path::new("/home/tester");
    let locations = external_skill_locations(home);
    assert_eq!(
        locations,
        vec![
            (home.join(".claude").join("skills"), "external_claude"),
            (home.join(".agents").join("skills"), "external_agents"),
            (home.join(".agent").join("skills"), "external_agent"),
            (home.join(".cursor").join("skills"), "external_cursor"),
        ]
    );
}

#[tokio::test]
async fn rebind_atomically_clears_old_previews_and_updates_paths() {
    let temp = tempfile::tempdir().unwrap();
    let service = test_service(temp.path());
    let old_preview_root = temp
        .path()
        .join("old-user")
        .join("cache")
        .join("skill_install")
        .join("preview-token");
    fs::create_dir_all(&old_preview_root).unwrap();
    fs::write(old_preview_root.join("marker"), b"old scope").unwrap();
    service.previews.lock().await.insert(
        "preview-token".to_string(),
        PreviewEntry {
            expires_at: i64::MAX,
            preview_root: old_preview_root.clone(),
            source_root: PathBuf::new(),
            source_hash: String::new(),
            candidates: Vec::new(),
            enterprise_sync: false,
            origin_dir: None,
            source_type: String::new(),
            source_ref: String::new(),
            host_risk_codes: Vec::new(),
        },
    );

    let next_root = temp.path().join("next-user");
    service
        .rebind_account_scope(
            "next-hash".to_string(),
            next_root.clone(),
            next_root.join("skills"),
            next_root.join("cache"),
        )
        .await;

    assert!(service.previews.lock().await.is_empty());
    assert!(!old_preview_root.exists());
    assert_eq!(
        service.context().install_root,
        next_root
            .join("skills")
            .join(USER_SKILLS_DIR)
            .to_string_lossy()
    );
}

#[tokio::test]
async fn stop_all_rejects_new_scope_operations_until_rebound() {
    let temp = tempfile::tempdir().unwrap();
    let service = test_service(temp.path());
    service.stop_all().await;

    let error = service
        .preview(SkillInstallPreviewRequest {
            source: SkillInstallSource::LocalDirectory {
                path: temp.path().to_string_lossy().to_string(),
            },
        })
        .await
        .unwrap_err();

    assert!(matches!(error, SkillInstallError::ScopeUnavailable));
}

#[tokio::test]
async fn uninstall_creates_missing_staging_root_before_quarantine() {
    let temp = tempfile::tempdir().unwrap();
    let service = test_service(temp.path());
    let user_root = temp.path().join("old-user");
    let skill_dir = user_root.join("skills").join(USER_SKILLS_DIR).join("demo");
    fs::create_dir_all(&skill_dir).unwrap();
    fs::write(skill_dir.join("SKILL.md"), "---\nname: demo\n---").unwrap();
    crate::commands::skills::db::upsert_skill(
        &user_root,
        crate::commands::skills::db::SkillRow {
            name: "demo".to_string(),
            source_path: skill_dir.to_string_lossy().to_string(),
            ..Default::default()
        },
    )
    .unwrap();
    let staging_root = user_root.join("cache").join("skill_install");
    assert!(!staging_root.exists());

    let error = service
        .uninstall(SkillUninstallRequest {
            name: "demo".to_string(),
            enterprise_action: None,
        })
        .await
        .unwrap_err();

    // 没有 sidecar：隔离之后的重载失败并回滚；关键是没有卡在隔离这一步的 IO 上。
    assert!(!matches!(error, SkillInstallError::Io(_)), "{error:?}");
    assert!(staging_root.is_dir());
    assert!(skill_dir.join("SKILL.md").is_file());
}
