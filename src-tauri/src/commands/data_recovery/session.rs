//! Crash-safe recovery session journal.
//!
//! A session is persisted under `<config_dir>/recovery_sessions/<uuid>/session.json`.
//! Every update is written to a same-directory temporary file, flushed, atomically
//! renamed, and flushed again. Corrupt or unsupported journals fail closed.

use crate::state::AccountScopeToken;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const RECOVERY_SESSIONS_DIR: &str = "recovery_sessions";
const JOURNAL_FILE: &str = "session.json";
const JOURNAL_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RecoverySessionState {
    Inspect,
    Approved,
    Applying,
    Completed,
    Failed,
}

#[derive(
    Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq, PartialOrd, Ord,
)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryDomain {
    Workspace,
    Tasks,
    Skills,
    Conversations,
    Bindings,
    Memory,
    Output,
    Configuration,
    Plugins,
    ManagedFiles,
    Finalize,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDomainCounter {
    pub imported: u64,
    pub updated: u64,
    pub skipped: u64,
    pub conflicted: u64,
    pub failed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDomainCheckpoint {
    pub domain: RecoveryDomain,
    pub completed: bool,
    pub counter: RecoveryDomainCounter,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySession {
    pub schema_version: u32,
    pub session_id: String,
    pub source_root: PathBuf,
    pub source_inputs: Vec<PathBuf>,
    pub source_fingerprint: String,
    pub target_scope: AccountScopeToken,
    pub target_token_generation: u64,
    pub plan_hash: String,
    pub state: RecoverySessionState,
    pub snapshot_root: Option<PathBuf>,
    #[serde(default)]
    pub snapshot_fingerprint: Option<String>,
    pub checkpoints: Vec<RecoveryDomainCheckpoint>,
    pub created_at: String,
    pub updated_at: String,
}

impl RecoverySession {
    pub fn new(
        source_root: PathBuf,
        source_inputs: Vec<PathBuf>,
        source_fingerprint: String,
        target_scope: AccountScopeToken,
        plan_hash: String,
        domains: impl IntoIterator<Item = RecoveryDomain>,
    ) -> Self {
        let now = Utc::now().to_rfc3339();
        Self {
            schema_version: JOURNAL_SCHEMA_VERSION,
            session_id: Uuid::new_v4().to_string(),
            source_root,
            source_inputs,
            source_fingerprint,
            target_token_generation: target_scope.generation,
            target_scope,
            plan_hash,
            state: RecoverySessionState::Inspect,
            snapshot_root: None,
            snapshot_fingerprint: None,
            checkpoints: domains
                .into_iter()
                .map(|domain| RecoveryDomainCheckpoint {
                    domain,
                    completed: false,
                    counter: RecoveryDomainCounter::default(),
                    error: None,
                })
                .collect(),
            created_at: now.clone(),
            updated_at: now,
        }
    }

    pub fn transition(&mut self, next: RecoverySessionState) -> Result<(), String> {
        let allowed = matches!(
            (self.state, next),
            (
                RecoverySessionState::Inspect,
                RecoverySessionState::Approved
            ) | (
                RecoverySessionState::Approved,
                RecoverySessionState::Applying
            ) | (
                RecoverySessionState::Applying,
                RecoverySessionState::Applying
            ) | (
                RecoverySessionState::Applying,
                RecoverySessionState::Completed
            ) | (RecoverySessionState::Applying, RecoverySessionState::Failed)
                | (RecoverySessionState::Failed, RecoverySessionState::Approved)
        );
        if !allowed {
            return Err(format!(
                "invalid recovery session transition: {:?} -> {:?}",
                self.state, next
            ));
        }
        if next == RecoverySessionState::Completed
            && self
                .checkpoints
                .iter()
                .any(|checkpoint| !checkpoint.completed)
        {
            return Err("cannot complete recovery session with pending checkpoints".to_owned());
        }
        self.state = next;
        self.updated_at = Utc::now().to_rfc3339();
        Ok(())
    }

    pub fn checkpoint_mut(
        &mut self,
        domain: RecoveryDomain,
    ) -> Result<&mut RecoveryDomainCheckpoint, String> {
        self.checkpoints
            .iter_mut()
            .find(|checkpoint| checkpoint.domain == domain)
            .ok_or_else(|| format!("domain {domain:?} is not part of recovery plan"))
    }
}

pub struct RecoverySessionStore {
    root: PathBuf,
}

impl RecoverySessionStore {
    pub fn new(config_dir: &Path) -> Self {
        Self {
            root: config_dir.join(RECOVERY_SESSIONS_DIR),
        }
    }

    pub fn persist(&self, session: &RecoverySession) -> Result<(), String> {
        validate_session(session)?;
        let path = self.session_path(&session.session_id)?;
        let body = serde_json::to_vec_pretty(session)
            .map_err(|error| format!("serialize recovery journal: {error}"))?;
        durable_atomic_write(&path, &body)
    }

    pub fn load(&self, session_id: &str) -> Result<RecoverySession, String> {
        let path = self.session_path(session_id)?;
        let body =
            std::fs::read(&path).map_err(|error| format!("read recovery journal: {error}"))?;
        let session: RecoverySession = serde_json::from_slice(&body)
            .map_err(|error| format!("parse recovery journal: {error}"))?;
        validate_session(&session)?;
        if session.session_id != session_id {
            return Err("recovery journal session id mismatch".to_owned());
        }
        if let Some(snapshot_root) = &session.snapshot_root {
            if snapshot_root != &self.snapshot_path(session_id)? {
                return Err("recovery journal snapshot path mismatch".to_owned());
            }
        }
        Ok(session)
    }

    pub fn find_resumable(
        &self,
        source_root: &Path,
        source_fingerprint: &str,
        target_scope: &AccountScopeToken,
        plan_hash: &str,
    ) -> Result<Option<RecoverySession>, String> {
        let entries = match std::fs::read_dir(&self.root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(format!("read recovery sessions: {error}")),
        };
        let mut resumable = Vec::new();
        for entry in entries {
            let entry = entry.map_err(|error| format!("read recovery session entry: {error}"))?;
            if !entry
                .file_type()
                .map_err(|error| format!("read recovery session type: {error}"))?
                .is_dir()
            {
                continue;
            }
            let id = entry.file_name().to_string_lossy().to_string();
            if Uuid::parse_str(&id).is_err() {
                continue;
            }
            let session = self.load(&id)?;
            if session.source_root == source_root
                && session.source_fingerprint == source_fingerprint
                && &session.target_scope == target_scope
                && session.plan_hash == plan_hash
                && matches!(
                    session.state,
                    RecoverySessionState::Inspect
                        | RecoverySessionState::Approved
                        | RecoverySessionState::Applying
                )
            {
                resumable.push(session);
            }
        }
        Ok(resumable
            .into_iter()
            .max_by(|left, right| left.updated_at.cmp(&right.updated_at)))
    }

    pub fn snapshot_path(&self, session_id: &str) -> Result<PathBuf, String> {
        Uuid::parse_str(session_id).map_err(|_| "recovery session id is not a UUID".to_owned())?;
        Ok(self.root.join(session_id).join("target_snapshot"))
    }

    fn session_path(&self, session_id: &str) -> Result<PathBuf, String> {
        Uuid::parse_str(session_id).map_err(|_| "recovery session id is not a UUID".to_owned())?;
        Ok(self.root.join(session_id).join(JOURNAL_FILE))
    }
}

fn validate_session(session: &RecoverySession) -> Result<(), String> {
    if session.schema_version != JOURNAL_SCHEMA_VERSION {
        return Err(format!(
            "unsupported recovery journal schema {}",
            session.schema_version
        ));
    }
    Uuid::parse_str(&session.session_id)
        .map_err(|_| "recovery journal session id is not a UUID".to_owned())?;
    if session.source_fingerprint.is_empty() || session.plan_hash.is_empty() {
        return Err("recovery journal fingerprints must not be empty".to_owned());
    }
    if session.target_token_generation != session.target_scope.generation {
        return Err("recovery journal target generation mismatch".to_owned());
    }
    if matches!(
        session.state,
        RecoverySessionState::Applying | RecoverySessionState::Completed
    ) && (session.snapshot_root.is_none() || session.snapshot_fingerprint.is_none())
    {
        return Err("active recovery journal has no verified target snapshot".to_owned());
    }
    let mut domains = session
        .checkpoints
        .iter()
        .map(|checkpoint| checkpoint.domain)
        .collect::<Vec<_>>();
    let before = domains.len();
    domains.sort();
    domains.dedup();
    if before != domains.len() {
        return Err("recovery journal contains duplicate domain checkpoints".to_owned());
    }
    if session.state == RecoverySessionState::Completed
        && session
            .checkpoints
            .iter()
            .any(|checkpoint| !checkpoint.completed)
    {
        return Err("completed recovery journal contains pending checkpoints".to_owned());
    }
    Ok(())
}

fn durable_atomic_write(path: &Path, body: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "recovery journal path has no parent".to_owned())?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("create recovery journal directory: {error}"))?;
    let temp = parent.join(format!(
        ".{JOURNAL_FILE}.tmp.{}.{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    let result = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|error| format!("create recovery journal temp file: {error}"))?;
        file.write_all(body)
            .map_err(|error| format!("write recovery journal: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("flush recovery journal: {error}"))?;
        drop(file);
        std::fs::rename(&temp, path)
            .map_err(|error| format!("replace recovery journal: {error}"))?;
        OpenOptions::new()
            .write(true)
            .open(path)
            .and_then(|file| file.sync_all())
            .map_err(|error| format!("flush committed recovery journal: {error}"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

pub fn fingerprint_paths(root: &Path, relative_paths: &[PathBuf]) -> Result<String, String> {
    let mut hasher = Sha256::new();
    hasher.update(b"stabledge-recovery-source-v1\0");
    let mut paths = relative_paths.to_vec();
    paths.sort();
    for relative in paths {
        if relative.is_absolute()
            || relative
                .components()
                .any(|part| matches!(part, std::path::Component::ParentDir))
        {
            return Err("recovery fingerprint path escapes source root".to_owned());
        }
        fingerprint_entry(root, &relative, &mut hasher)?;
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn fingerprint_entry(root: &Path, relative: &Path, hasher: &mut Sha256) -> Result<(), String> {
    let path = root.join(relative);
    let metadata = match std::fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            hasher.update(b"missing\0");
            hasher.update(relative.to_string_lossy().as_bytes());
            return Ok(());
        }
        Err(error) => return Err(format!("read recovery source metadata: {error}")),
    };
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "recovery source contains symlink: {}",
            relative.display()
        ));
    }
    hasher.update(relative.to_string_lossy().replace('\\', "/").as_bytes());
    if metadata.is_dir() {
        hasher.update(b"\0dir\0");
        let mut children = std::fs::read_dir(&path)
            .map_err(|error| format!("read recovery source directory: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("read recovery source entry: {error}"))?;
        children.sort_by_key(|entry| entry.file_name());
        for child in children {
            fingerprint_entry(root, &relative.join(child.file_name()), hasher)?;
        }
    } else if metadata.is_file() {
        hasher.update(b"\0file\0");
        hasher.update(metadata.len().to_le_bytes());
        let mut file =
            File::open(&path).map_err(|error| format!("open recovery source file: {error}"))?;
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let read = file
                .read(&mut buffer)
                .map_err(|error| format!("hash recovery source file: {error}"))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
    } else {
        return Err(format!(
            "unsupported recovery source entry: {}",
            relative.display()
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn token() -> AccountScopeToken {
        AccountScopeToken {
            auth_tenant_id: "tenant".to_owned(),
            principal_key: "principal".to_owned(),
            storage_tenant_key: "storage-tenant".to_owned(),
            storage_user_key: "storage-user".to_owned(),
            generation: 7,
        }
    }

    #[test]
    fn journal_round_trip_and_checkpoint_resume() {
        let config = tempdir().unwrap();
        let store = RecoverySessionStore::new(config.path());
        let mut session = RecoverySession::new(
            PathBuf::from("source"),
            vec![PathBuf::from("user.db")],
            "source-fingerprint".to_owned(),
            token(),
            "plan-hash".to_owned(),
            [RecoveryDomain::Workspace, RecoveryDomain::Tasks],
        );
        store.persist(&session).unwrap();
        session.transition(RecoverySessionState::Approved).unwrap();
        session.snapshot_root = Some(store.snapshot_path(&session.session_id).unwrap());
        session.snapshot_fingerprint = Some("snapshot-fingerprint".to_owned());
        session.transition(RecoverySessionState::Applying).unwrap();
        let checkpoint = session.checkpoint_mut(RecoveryDomain::Workspace).unwrap();
        checkpoint.completed = true;
        checkpoint.counter.imported = 2;
        store.persist(&session).unwrap();

        let loaded = store.load(&session.session_id).unwrap();
        assert_eq!(loaded, session);
        assert!(loaded
            .checkpoints
            .iter()
            .any(|checkpoint| checkpoint.domain == RecoveryDomain::Tasks && !checkpoint.completed));
    }

    #[test]
    fn corrupt_or_incomplete_journal_fails_closed() {
        let config = tempdir().unwrap();
        let store = RecoverySessionStore::new(config.path());
        let session = RecoverySession::new(
            PathBuf::from("source"),
            vec![PathBuf::from("user.db")],
            "source-fingerprint".to_owned(),
            token(),
            "plan-hash".to_owned(),
            [RecoveryDomain::Workspace],
        );
        store.persist(&session).unwrap();
        let path = store.session_path(&session.session_id).unwrap();
        std::fs::write(path, b"{\"state\":\"completed\"").unwrap();

        assert!(store.load(&session.session_id).is_err());
    }

    #[test]
    fn completed_state_requires_every_checkpoint() {
        let mut session = RecoverySession::new(
            PathBuf::from("source"),
            vec![PathBuf::from("user.db")],
            "source-fingerprint".to_owned(),
            token(),
            "plan-hash".to_owned(),
            [RecoveryDomain::Workspace],
        );
        session.transition(RecoverySessionState::Approved).unwrap();
        session.transition(RecoverySessionState::Applying).unwrap();
        assert!(session.transition(RecoverySessionState::Completed).is_err());
    }

    #[test]
    fn applying_journal_without_snapshot_integrity_fails_closed() {
        let config = tempdir().unwrap();
        let store = RecoverySessionStore::new(config.path());
        let mut session = RecoverySession::new(
            PathBuf::from("source"),
            vec![PathBuf::from("user.db")],
            "source-fingerprint".to_owned(),
            token(),
            "plan-hash".to_owned(),
            [RecoveryDomain::Workspace],
        );
        session.transition(RecoverySessionState::Approved).unwrap();
        session.transition(RecoverySessionState::Applying).unwrap();
        assert!(store.persist(&session).is_err());
    }

    #[test]
    fn inspect_can_find_an_approved_session_for_resume() {
        let config = tempdir().unwrap();
        let store = RecoverySessionStore::new(config.path());
        let mut session = RecoverySession::new(
            PathBuf::from("source"),
            vec![PathBuf::from("user.db")],
            "source-fingerprint".to_owned(),
            token(),
            "plan-hash".to_owned(),
            [RecoveryDomain::Workspace],
        );
        session.transition(RecoverySessionState::Approved).unwrap();
        store.persist(&session).unwrap();

        assert_eq!(
            store
                .find_resumable(
                    Path::new("source"),
                    "source-fingerprint",
                    &token(),
                    "plan-hash",
                )
                .unwrap()
                .map(|value| value.session_id),
            Some(session.session_id)
        );
        assert!(store
            .find_resumable(Path::new("source"), "changed", &token(), "plan-hash",)
            .unwrap()
            .is_none());
    }

    #[test]
    fn resumable_lookup_fails_closed_on_corrupt_journal() {
        let config = tempdir().unwrap();
        let store = RecoverySessionStore::new(config.path());
        let id = Uuid::new_v4().to_string();
        let path = store.session_path(&id).unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"{broken").unwrap();

        assert!(store
            .find_resumable(
                Path::new("source"),
                "source-fingerprint",
                &token(),
                "plan-hash",
            )
            .is_err());
    }

    #[test]
    fn source_fingerprint_is_deterministic_and_content_sensitive() {
        let source = tempdir().unwrap();
        std::fs::create_dir_all(source.path().join("tasks")).unwrap();
        std::fs::write(source.path().join("user.db"), b"db").unwrap();
        std::fs::write(source.path().join("tasks").join("index.json"), b"[]").unwrap();
        let paths = [PathBuf::from("user.db"), PathBuf::from("tasks")];

        let first = fingerprint_paths(source.path(), &paths).unwrap();
        let second = fingerprint_paths(source.path(), &paths).unwrap();
        assert_eq!(first, second);
        std::fs::write(source.path().join("tasks").join("index.json"), b"[1]").unwrap();
        assert_ne!(first, fingerprint_paths(source.path(), &paths).unwrap());
    }
}
