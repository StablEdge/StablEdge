//! Legacy shared WebView2 profile adoption for the account-scoped default identity.

use crate::commands::browser_identity::DEFAULT_IDENTITY_ID;
use crate::commands::browser_profile_pending::{pending_path, PendingMigration};
use crate::commands::error::{CommandResult, SerializableError};
use crate::ipc::constants::windows::BROWSER_TAB_PREFIX;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

const DECISION_FILE: &str = ".legacy-profile-decision-v1.json";
const LEGACY_DETECTION_FILE: &str = "browser-legacy-profile-detection-v1.json";

pub mod codes {
    pub const MIGRATION_REQUIRED: &str = "BROWSER_PROFILE_MIGRATION_REQUIRED";
    pub const MIGRATION_FAILED: &str = "BROWSER_PROFILE_MIGRATION_FAILED";
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BrowserLegacyProfileState {
    pub legacy_exists: bool,
    pub default_profile_exists: bool,
    pub decision_required: bool,
    pub restart_required: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum BrowserLegacyProfileChoice {
    KeepLegacy,
    CopyToCurrentAccount,
    ClearAndCreate,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LegacyDetection {
    schema_version: u32,
    eligible: bool,
}

fn legacy_profile_dir() -> Result<PathBuf, String> {
    let executable =
        std::env::current_exe().map_err(|error| format!("current executable: {error}"))?;
    let mut value = executable.into_os_string();
    value.push(".WebView2");
    Ok(PathBuf::from(value))
}

fn default_profile_dir(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::BROWSER_IDENTITIES)
        .join(DEFAULT_IDENTITY_ID)
}

fn decision_path(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::state::paths::BROWSER_IDENTITIES)
        .join(DECISION_FILE)
}

fn legacy_detection_path(config_dir: &Path) -> PathBuf {
    config_dir.join(LEGACY_DETECTION_FILE)
}

fn persist_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "marker has no parent".to_owned())?;
    std::fs::create_dir_all(parent).map_err(|error| format!("create marker parent: {error}"))?;
    let temporary = path.with_extension("tmp");
    let encoded =
        serde_json::to_vec_pretty(value).map_err(|error| format!("encode marker: {error}"))?;
    std::fs::write(&temporary, encoded).map_err(|error| format!("write marker: {error}"))?;
    std::fs::OpenOptions::new()
        .write(true)
        .open(&temporary)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("flush marker: {error}"))?;
    std::fs::rename(&temporary, path).map_err(|error| format!("commit marker: {error}"))
}

fn write_decision(user_root: &Path, choice: BrowserLegacyProfileChoice) -> Result<(), String> {
    persist_json(
        &decision_path(user_root),
        &serde_json::json!({ "schemaVersion": 1, "choice": choice }),
    )
}

fn legacy_profile_available(config_dir: &Path) -> Result<bool, String> {
    let marker = legacy_detection_path(config_dir);
    if !marker.is_file() {
        return if legacy_profile_dir()?.is_dir() {
            Err("legacy browser profile detection state is missing".to_owned())
        } else {
            Ok(false)
        };
    }
    let raw =
        std::fs::read(marker).map_err(|error| format!("read legacy detection state: {error}"))?;
    let state: LegacyDetection = serde_json::from_slice(&raw)
        .map_err(|error| format!("decode legacy detection state: {error}"))?;
    if state.schema_version != 1 {
        return Err("unsupported legacy browser profile detection schema".to_owned());
    }
    Ok(state.eligible && legacy_profile_dir()?.is_dir())
}

pub(crate) fn ensure_default_profile_ready(
    config_dir: &Path,
    user_root: &Path,
) -> CommandResult<PathBuf> {
    let target = default_profile_dir(user_root);
    if target.is_dir() {
        return Ok(target);
    }
    let legacy_exists = legacy_profile_available(config_dir)
        .map_err(|error| SerializableError::new(codes::MIGRATION_FAILED, error))?;
    if legacy_exists && !decision_path(user_root).is_file() {
        return Err(SerializableError::new(
            codes::MIGRATION_REQUIRED,
            "检测到旧版共享浏览器 Profile，请先选择保留、复制或清空",
        ));
    }
    std::fs::create_dir_all(&target).map_err(|error| {
        SerializableError::new(
            codes::MIGRATION_FAILED,
            format!("create account browser profile: {error}"),
        )
    })?;
    Ok(target)
}

#[tauri::command]
#[specta::specta]
pub async fn browser_legacy_profile_status(
    state: State<'_, AppState>,
) -> CommandResult<BrowserLegacyProfileState> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    let legacy_exists = legacy_profile_available(&state.config_dir)
        .map_err(|error| SerializableError::new(codes::MIGRATION_FAILED, error))?;
    let target = default_profile_dir(&state.user_root());
    let restart_required = pending_path(&state.config_dir).is_file();
    Ok(BrowserLegacyProfileState {
        legacy_exists,
        default_profile_exists: target.is_dir(),
        decision_required: legacy_exists
            && !target.is_dir()
            && !decision_path(&state.user_root()).is_file()
            && !restart_required,
        restart_required,
    })
}

async fn close_browser_webviews(app: &AppHandle) -> Result<(), String> {
    for (label, webview) in app.webviews() {
        if label.starts_with(BROWSER_TAB_PREFIX) {
            webview
                .close()
                .map_err(|error| format!("close {label}: {error}"))?;
        }
    }
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        if !app
            .webviews()
            .keys()
            .any(|label| label.starts_with(BROWSER_TAB_PREFIX))
        {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("timed out waiting for browser WebView handles to close".to_owned());
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

#[tauri::command]
#[specta::specta]
pub async fn browser_legacy_profile_choose(
    app: AppHandle,
    state: State<'_, AppState>,
    choice: BrowserLegacyProfileChoice,
) -> CommandResult<BrowserLegacyProfileState> {
    let _scope_guard = state.account_scope_write_lock.read().await;
    close_browser_webviews(&app)
        .await
        .map_err(|error| SerializableError::new(codes::MIGRATION_FAILED, error))?;
    let user_root = state.user_root();
    let target = default_profile_dir(&user_root);
    match choice {
        BrowserLegacyProfileChoice::KeepLegacy => {
            let _ = std::fs::remove_file(pending_path(&state.config_dir));
            std::fs::create_dir_all(&target).map_err(|error| {
                SerializableError::new(codes::MIGRATION_FAILED, error.to_string())
            })?;
            write_decision(&user_root, choice)
                .map_err(|error| SerializableError::new(codes::MIGRATION_FAILED, error))?;
        }
        BrowserLegacyProfileChoice::ClearAndCreate => {
            let _ = std::fs::remove_file(pending_path(&state.config_dir));
            if target.exists() {
                std::fs::remove_dir_all(&target).map_err(|error| {
                    SerializableError::new(codes::MIGRATION_FAILED, error.to_string())
                })?;
            }
            std::fs::create_dir_all(&target).map_err(|error| {
                SerializableError::new(codes::MIGRATION_FAILED, error.to_string())
            })?;
            write_decision(&user_root, choice)
                .map_err(|error| SerializableError::new(codes::MIGRATION_FAILED, error))?;
        }
        BrowserLegacyProfileChoice::CopyToCurrentAccount => {
            let source = legacy_profile_dir()
                .map_err(|error| SerializableError::new(codes::MIGRATION_FAILED, error))?;
            if !source.is_dir() {
                return Err(SerializableError::new(
                    codes::MIGRATION_FAILED,
                    "legacy browser profile no longer exists",
                ));
            }
            persist_json(
                &pending_path(&state.config_dir),
                &PendingMigration {
                    schema_version: 1,
                    source,
                    target,
                },
            )
            .map_err(|error| SerializableError::new(codes::MIGRATION_FAILED, error))?;
        }
    }
    drop(_scope_guard);
    browser_legacy_profile_status(state).await
}

fn copy_tree(source: &Path, target: &Path) -> Result<(), String> {
    std::fs::create_dir_all(target).map_err(|error| format!("create staging: {error}"))?;
    for entry in std::fs::read_dir(source).map_err(|error| format!("read source: {error}"))? {
        let entry = entry.map_err(|error| format!("read source entry: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("source metadata: {error}"))?;
        let destination = target.join(entry.file_name());
        if file_type.is_symlink() {
            return Err(format!(
                "legacy profile contains unsupported symlink: {}",
                entry.path().display()
            ));
        }
        if file_type.is_dir() {
            copy_tree(&entry.path(), &destination)?;
        } else if file_type.is_file() {
            std::fs::copy(entry.path(), &destination)
                .map_err(|error| format!("copy profile file: {error}"))?;
        }
    }
    Ok(())
}

fn tree_digest(root: &Path) -> Result<(u64, String), String> {
    fn visit(
        root: &Path,
        current: &Path,
        count: &mut u64,
        hash: &mut Sha256,
    ) -> Result<(), String> {
        let mut entries = std::fs::read_dir(current)
            .map_err(|error| format!("read profile for validation: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("read profile entry for validation: {error}"))?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let relative = path
                .strip_prefix(root)
                .map_err(|error| format!("profile relative path: {error}"))?;
            hash.update(relative.to_string_lossy().as_bytes());
            let file_type = entry
                .file_type()
                .map_err(|error| format!("profile entry type: {error}"))?;
            if file_type.is_dir() {
                visit(root, &path, count, hash)?;
            } else if file_type.is_file() {
                *count += 1;
                let bytes =
                    std::fs::read(&path).map_err(|error| format!("hash profile file: {error}"))?;
                hash.update((bytes.len() as u64).to_le_bytes());
                hash.update(bytes);
            }
        }
        Ok(())
    }
    let mut count = 0;
    let mut hash = Sha256::new();
    visit(root, root, &mut count, &mut hash)?;
    Ok((count, format!("{:x}", hash.finalize())))
}

fn cold_probe(root: &Path) -> Result<(), String> {
    let default = root.join("Default");
    if default.exists() && !default.is_dir() {
        return Err("copied WebView2 Default profile is not a directory".to_owned());
    }
    fn probe(current: &Path) -> Result<(), String> {
        for entry in
            std::fs::read_dir(current).map_err(|error| format!("probe profile tree: {error}"))?
        {
            let entry = entry.map_err(|error| format!("probe profile entry: {error}"))?;
            let path = entry.path();
            let file_type = entry
                .file_type()
                .map_err(|error| format!("probe profile metadata: {error}"))?;
            if file_type.is_dir() {
                probe(&path)?;
                continue;
            }
            if path.file_name().and_then(|value| value.to_str()) == Some("CURRENT") {
                let manifest = std::fs::read_to_string(&path)
                    .map_err(|error| format!("read LevelDB CURRENT: {error}"))?;
                if !path
                    .parent()
                    .is_some_and(|parent| parent.join(manifest.trim()).is_file())
                {
                    return Err(format!(
                        "LevelDB manifest referenced by {} is missing",
                        path.display()
                    ));
                }
            }
            let mut header = [0u8; 16];
            let is_sqlite = std::fs::File::open(&path)
                .and_then(|mut file| std::io::Read::read_exact(&mut file, &mut header))
                .is_ok()
                && &header == b"SQLite format 3\0";
            if is_sqlite {
                let conn = rusqlite::Connection::open_with_flags(
                    &path,
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
                        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
                )
                .map_err(|error| format!("cold-open copied SQLite {}: {error}", path.display()))?;
                let integrity: String = conn
                    .query_row("PRAGMA integrity_check", [], |row| row.get(0))
                    .map_err(|error| format!("probe copied SQLite {}: {error}", path.display()))?;
                if integrity != "ok" {
                    return Err(format!(
                        "copied SQLite {} failed integrity check: {integrity}",
                        path.display()
                    ));
                }
            }
        }
        Ok(())
    }
    probe(root)
}

/// Runs only in the first instance, first thing in `setup`; no WebView uses the profiles yet.
pub(crate) fn initialize_legacy_profile_detection(config_dir: &Path) -> Result<(), String> {
    let marker = legacy_detection_path(config_dir);
    if marker.is_file() {
        return Ok(());
    }
    let eligible = legacy_profile_dir()?.is_dir();
    persist_json(
        &marker,
        &LegacyDetection {
            schema_version: 1,
            eligible,
        },
    )
}

/// Runs only in the first instance, first thing in `setup`; no WebView uses the profiles yet.
pub(crate) fn apply_pending_profile_migration(config_dir: &Path) -> Result<(), String> {
    let marker = pending_path(config_dir);
    if !marker.is_file() {
        return Ok(());
    }
    let raw = std::fs::read(&marker).map_err(|error| format!("read migration marker: {error}"))?;
    let pending: PendingMigration = serde_json::from_slice(&raw)
        .map_err(|error| format!("decode migration marker: {error}"))?;
    if pending.schema_version != 1
        || pending.source != legacy_profile_dir()?
        || !pending.target.starts_with(config_dir)
        || pending.target.file_name().and_then(|value| value.to_str()) != Some(DEFAULT_IDENTITY_ID)
    {
        return Err("browser profile migration marker failed validation".to_owned());
    }
    let parent = pending
        .target
        .parent()
        .ok_or_else(|| "browser profile target has no parent".to_owned())?;
    std::fs::create_dir_all(parent).map_err(|error| format!("create profile parent: {error}"))?;
    let staging = parent.join(format!(".default-staging-{}", uuid::Uuid::new_v4()));
    let result = (|| {
        copy_tree(&pending.source, &staging)?;
        if tree_digest(&pending.source)? != tree_digest(&staging)? {
            return Err("copied browser profile digest mismatch".to_owned());
        }
        cold_probe(&staging)?;
        if pending.target.exists() {
            if pending
                .target
                .read_dir()
                .map_or(true, |mut entries| entries.next().is_some())
            {
                return Err("target browser profile is not empty".to_owned());
            }
            std::fs::remove_dir(&pending.target)
                .map_err(|error| format!("remove empty target profile: {error}"))?;
        }
        std::fs::rename(&staging, &pending.target)
            .map_err(|error| format!("activate copied browser profile: {error}"))?;
        let user_root = parent
            .parent()
            .ok_or_else(|| "browser profile target is outside a user root".to_owned())?;
        write_decision(user_root, BrowserLegacyProfileChoice::CopyToCurrentAccount)?;
        std::fs::remove_file(&marker).map_err(|error| format!("remove migration marker: {error}"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staging);
        // Leave the legacy source untouched and return to the explicit choice state on the next
        // UI load instead of retrying forever or silently activating an empty profile.
        let _ = std::fs::remove_file(&marker);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::browser_profile_pending::cancel_pending_profile_migration;
    use tempfile::tempdir;

    #[test]
    fn staged_copy_is_complete_and_legacy_is_retained() {
        let root = tempdir().unwrap();
        let source = root.path().join("legacy");
        let staging = root.path().join("staging");
        std::fs::create_dir_all(source.join("Default").join("Local Storage")).unwrap();
        std::fs::write(source.join("Default").join("Cookies"), b"cookie-data").unwrap();
        copy_tree(&source, &staging).unwrap();
        assert_eq!(
            tree_digest(&source).unwrap(),
            tree_digest(&staging).unwrap()
        );
        assert!(source.join("Default").join("Cookies").is_file());
    }

    #[test]
    fn cold_probe_rejects_corrupt_sqlite_without_touching_legacy() {
        let root = tempdir().unwrap();
        let legacy = root.path().join("legacy");
        let staging = root.path().join("staging");
        std::fs::create_dir_all(legacy.join("Default")).unwrap();
        let corrupt = [
            b"SQLite format 3\0".as_slice(),
            b"not-a-valid-database".as_slice(),
        ]
        .concat();
        std::fs::write(legacy.join("Default").join("Cookies"), &corrupt).unwrap();
        copy_tree(&legacy, &staging).unwrap();

        assert!(cold_probe(&staging).is_err());
        assert_eq!(
            std::fs::read(legacy.join("Default").join("Cookies")).unwrap(),
            corrupt
        );
    }

    #[test]
    fn reset_cancels_only_the_matching_accounts_pending_copy() {
        let root = tempdir().unwrap();
        let config = root.path().join("config");
        let user = config.join("tenants").join("t").join("users").join("u");
        let other = config.join("tenants").join("t").join("users").join("other");
        let marker = pending_path(&config);
        persist_json(
            &marker,
            &PendingMigration {
                schema_version: 1,
                source: root.path().join("legacy"),
                target: default_profile_dir(&user),
            },
        )
        .unwrap();

        cancel_pending_profile_migration(&config, &other).unwrap();
        assert!(marker.is_file());
        cancel_pending_profile_migration(&config, &user).unwrap();
        assert!(!marker.exists());
    }
}
