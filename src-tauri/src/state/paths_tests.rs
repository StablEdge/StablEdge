use super::*;
use std::io;
use tempfile::tempdir;

enum InjectedFailure {
    Rename(io::ErrorKind),
    Metadata(PathBuf),
    PartialSentinelWrite,
    ReadDir(PathBuf),
    RemovePending,
}

struct FaultIo {
    failure: InjectedFailure,
}

impl MigrationIo for FaultIo {
    fn exists(&self, path: &Path) -> io::Result<bool> {
        if matches!(&self.failure, InjectedFailure::Metadata(failed) if failed == path) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "injected"));
        }
        StdMigrationIo.exists(path)
    }

    fn dir_is_empty(&self, path: &Path) -> io::Result<bool> {
        if matches!(&self.failure, InjectedFailure::ReadDir(failed) if failed == path) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "injected"));
        }
        StdMigrationIo.dir_is_empty(path)
    }

    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        StdMigrationIo.create_dir_all(path)
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        if let InjectedFailure::Rename(kind) = &self.failure {
            return Err(io::Error::new(*kind, "injected"));
        }
        StdMigrationIo.rename(from, to)
    }

    fn write_atomic(&self, path: &Path, body: &[u8]) -> io::Result<()> {
        if matches!(&self.failure, InjectedFailure::PartialSentinelWrite)
            && path.file_name().and_then(|name| name.to_str()) == Some(MIGRATED_FROM_V0)
        {
            std::fs::write(path, b"{\"version\":1")?;
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "injected"));
        }
        StdMigrationIo.write_atomic(path, body)
    }

    fn read_to_string(&self, path: &Path) -> io::Result<String> {
        StdMigrationIo.read_to_string(path)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        if matches!(&self.failure, InjectedFailure::RemovePending)
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".pending"))
        {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "injected"));
        }
        StdMigrationIo.remove_file(path)
    }

    fn remove_dir(&self, path: &Path) -> io::Result<()> {
        StdMigrationIo.remove_dir(path)
    }
}

fn seed_legacy_root(config: &Path, hash: &str, name: &str) -> PathBuf {
    let old = config.join(hash);
    std::fs::create_dir_all(&old).expect("create old user_root");
    std::fs::write(old.join(name), b"legacy-data").expect("seed legacy file");
    old
}

#[test]
fn tenant_user_root_layout_is_locked() {
    let cfg = PathBuf::from("/tmp/X");
    let path = tenant_user_root(&cfg, "default", "abcd1234");
    let segments: Vec<&str> = path
        .iter()
        .map(|part| part.to_str().unwrap_or(""))
        .collect();
    let tail = &segments[segments.len().saturating_sub(4)..];
    assert_eq!(tail, &["tenants", "default", "users", "abcd1234"]);
    assert_eq!(DEFAULT_TENANT_ID, "default");
}

#[test]
fn migrate_v0_flat_user_root_moves_old_dir_and_writes_sentinel() {
    let dir = tempdir().expect("tempdir");
    let config = dir.path();
    let hash = "deadbeef";
    let old = seed_legacy_root(config, hash, "preferences.json");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);

    migrate_v0_flat_user_root(config, hash, &new_root).expect("migration should succeed");

    assert!(!old.exists(), "old flat dir should be moved away");
    assert!(new_root.join("preferences.json").exists());
    let sentinel_body =
        std::fs::read_to_string(new_root.join(MIGRATED_FROM_V0)).expect("read sentinel");
    let sentinel: MigrationMarker = serde_json::from_str(&sentinel_body).expect("valid marker");
    assert_eq!(sentinel.version, 1);
    assert_eq!(sentinel.kind, "completed");
    assert_eq!(sentinel.user_hash, hash);
    assert_eq!(sentinel.source, old.to_string_lossy());
    assert_eq!(sentinel.target, new_root.to_string_lossy());
}

#[test]
fn migrate_v0_flat_user_root_is_idempotent_after_first_run() {
    let dir = tempdir().expect("tempdir");
    let config = dir.path();
    let hash = "feedface";
    seed_legacy_root(config, hash, "a.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    migrate_v0_flat_user_root(config, hash, &new_root).unwrap();

    let sentinel = new_root.join(MIGRATED_FROM_V0);
    let before = std::fs::metadata(&sentinel)
        .and_then(|meta| meta.modified())
        .ok();
    std::thread::sleep(std::time::Duration::from_millis(50));
    migrate_v0_flat_user_root(config, hash, &new_root).unwrap();
    let after = std::fs::metadata(&sentinel)
        .and_then(|meta| meta.modified())
        .ok();

    assert_eq!(before, after, "second call must not rewrite sentinel");
}

#[test]
fn migrate_v0_flat_user_root_refuses_to_merge_when_both_have_content() {
    let dir = tempdir().expect("tempdir");
    let config = dir.path();
    let hash = "1234abcd";
    let old = seed_legacy_root(config, hash, "v0.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    std::fs::create_dir_all(&new_root).unwrap();
    std::fs::write(new_root.join("v1.txt"), b"v1").unwrap();

    let error = migrate_v0_flat_user_root(config, hash, &new_root)
        .expect_err("collision should fail closed");

    assert!(error.contains("SCOPE_PATH_MIGRATION_FAILED"));
    assert!(old.join("v0.txt").exists());
    assert!(new_root.join("v1.txt").exists());
}

#[test]
fn migrate_v0_flat_user_root_refuses_when_old_reappears_after_sentinel() {
    let dir = tempdir().expect("tempdir");
    let config = dir.path();
    let hash = "reappear";
    let old = seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    migrate_v0_flat_user_root(config, hash, &new_root).unwrap();

    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("rollback.txt"), b"rollback-data").unwrap();
    let error = migrate_v0_flat_user_root(config, hash, &new_root)
        .expect_err("old data reappearing must fail closed");

    assert!(error.contains("SCOPE_PATH_MIGRATION_FAILED"));
    assert!(old.join("rollback.txt").exists());
    assert!(new_root.join("data.txt").exists());
}

#[test]
fn migrate_v0_flat_user_root_rename_failure_is_fatal_and_preserves_source() {
    let dir = tempdir().expect("tempdir");
    let config = dir.path();
    let hash = "renamefail";
    let old = seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);

    let error = migrate_v0_flat_user_root_with(
        &FaultIo {
            failure: InjectedFailure::Rename(io::ErrorKind::PermissionDenied),
        },
        config,
        hash,
        &new_root,
    )
    .expect_err("rename failure must stop startup");

    assert!(error.contains("SCOPE_PATH_MIGRATION_FAILED"));
    assert!(error.contains("rename"));
    assert!(old.join("data.txt").exists(), "source data must remain");
    assert!(!new_root.exists(), "target user_root must not be created");
    assert!(
        !new_root.join("user.db").exists(),
        "empty DB must not be initialized"
    );
}

#[test]
fn migrate_v0_flat_user_root_resumes_after_sentinel_write_failure() {
    let dir = tempdir().expect("tempdir");
    let config = dir.path();
    let hash = "sentinelfail";
    let old = seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    let pending = new_root
        .parent()
        .unwrap()
        .join(format!(".migrating_from_v0-{hash}.pending"));

    let error = migrate_v0_flat_user_root_with(
        &FaultIo {
            failure: InjectedFailure::PartialSentinelWrite,
        },
        config,
        hash,
        &new_root,
    )
    .expect_err("sentinel failure must stop startup");

    assert!(error.contains("SCOPE_PATH_MIGRATION_FAILED"));
    assert!(!old.exists(), "rename already moved the source");
    assert!(
        new_root.join("data.txt").exists(),
        "moved data must remain intact"
    );
    assert!(
        new_root.join(MIGRATED_FROM_V0).exists(),
        "injected partial final marker models a failed non-atomic legacy write"
    );
    assert!(
        pending.exists(),
        "pending marker must make the failure resumable"
    );
    assert!(
        !new_root.join("user.db").exists(),
        "failed startup must not initialize an empty database"
    );

    let retry_error = migrate_v0_flat_user_root(config, hash, &new_root)
        .expect_err("partial sentinel must remain fail closed");
    assert!(retry_error.contains("malformed"));
    std::fs::remove_file(new_root.join(MIGRATED_FROM_V0)).unwrap();
    migrate_v0_flat_user_root(config, hash, &new_root).expect("retry should finish after repair");
    assert!(new_root.join(MIGRATED_FROM_V0).exists());
    assert!(new_root.join("data.txt").exists());
    assert!(
        !pending.exists(),
        "completed migration must clear its marker"
    );
}

#[test]
fn migrate_v0_flat_user_root_directory_read_failure_is_fatal() {
    let dir = tempdir().unwrap();
    let config = dir.path();
    let hash = "readfailure";
    let old = seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    std::fs::create_dir_all(&new_root).unwrap();
    std::fs::write(
        new_root.join(MIGRATED_FROM_V0),
        format!("migrated_at: now\nmigrated_from: {}\n", old.display()),
    )
    .unwrap();

    let error = migrate_v0_flat_user_root_with(
        &FaultIo {
            failure: InjectedFailure::ReadDir(old.clone()),
        },
        config,
        hash,
        &new_root,
    )
    .expect_err("read_dir failure must not be interpreted as empty");

    assert!(error.contains("SCOPE_PATH_MIGRATION_FAILED"));
    assert!(old.join("data.txt").exists());
}

#[test]
fn migrate_v0_flat_user_root_metadata_failure_is_fatal() {
    let dir = tempdir().unwrap();
    let config = dir.path();
    let hash = "metadatafailure";
    let old = seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);

    let error = migrate_v0_flat_user_root_with(
        &FaultIo {
            failure: InjectedFailure::Metadata(old.clone()),
        },
        config,
        hash,
        &new_root,
    )
    .expect_err("metadata failure must stop startup");

    assert!(error.contains("inspect source"));
    assert!(old.join("data.txt").exists());
}

#[test]
fn cross_volume_rename_failure_preserves_the_source() {
    let dir = tempdir().unwrap();
    let config = dir.path();
    let hash = "crossvolume";
    let old = seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);

    let error = migrate_v0_flat_user_root_with(
        &FaultIo {
            failure: InjectedFailure::Rename(io::ErrorKind::CrossesDevices),
        },
        config,
        hash,
        &new_root,
    )
    .expect_err("cross-volume rename must fail closed");

    assert!(error.contains("rename"));
    assert!(old.join("data.txt").exists());
    assert!(!new_root.exists());
}

#[test]
fn empty_legacy_root_does_not_block_an_existing_target() {
    let dir = tempdir().unwrap();
    let config = dir.path();
    let hash = "emptylegacy";
    let old = config.join(hash);
    std::fs::create_dir_all(&old).unwrap();
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    std::fs::create_dir_all(&new_root).unwrap();
    std::fs::write(new_root.join("user.db"), b"existing").unwrap();

    migrate_v0_flat_user_root(config, hash, &new_root)
        .expect("empty legacy root must not block a valid target");

    assert!(!old.exists());
    assert!(new_root.join("user.db").exists());
}

#[test]
fn pending_cleanup_failure_remains_resumable() {
    let dir = tempdir().unwrap();
    let config = dir.path();
    let hash = "cleanupfailure";
    seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);

    let error = migrate_v0_flat_user_root_with(
        &FaultIo {
            failure: InjectedFailure::RemovePending,
        },
        config,
        hash,
        &new_root,
    )
    .expect_err("pending cleanup failure must stop startup");
    assert!(error.contains("pending marker"));

    migrate_v0_flat_user_root(config, hash, &new_root)
        .expect("next startup should validate markers and finish cleanup");
    assert!(new_root.join("data.txt").exists());
}

#[test]
fn marker_from_another_scope_is_rejected() {
    let dir = tempdir().unwrap();
    let config = dir.path();
    let hash = "scopea";
    seed_legacy_root(config, hash, "data.txt");
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    let parent = new_root.parent().unwrap();
    std::fs::create_dir_all(parent).unwrap();
    let pending = parent.join(format!(".migrating_from_v0-{hash}.pending"));
    std::fs::write(
        &pending,
        br#"{"version":1,"kind":"pending","user_hash":"other","source":"x","target":"y"}"#,
    )
    .unwrap();

    let error = migrate_v0_flat_user_root(config, hash, &new_root)
        .expect_err("foreign marker must fail closed");
    assert!(error.contains("another scope"));
    assert!(config.join(hash).join("data.txt").exists());
}

#[test]
fn malformed_completed_marker_is_never_treated_as_success() {
    let dir = tempdir().unwrap();
    let config = dir.path();
    let hash = "badcompleted";
    let new_root = tenant_user_root(config, DEFAULT_TENANT_ID, hash);
    std::fs::create_dir_all(&new_root).unwrap();
    std::fs::write(new_root.join(MIGRATED_FROM_V0), b"{\"version\":1").unwrap();

    let error = migrate_v0_flat_user_root(config, hash, &new_root)
        .expect_err("partial completed marker must fail closed");
    assert!(error.contains("malformed"));
}
