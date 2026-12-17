//! TOFU（trust-on-first-use）主机指纹校验。
//!
//! 指纹（SHA256，OpenSSH 展示格式）存 `user.db` 的 `ssh_known_host` 表，
//! 按 `(host, port)` 唯一。首次连接未信任 → `Unknown`（前端弹指纹确认）；
//! 已信任且一致 → `Trusted`；已信任但指纹变化 → `Mismatch`（阻断 + 引导）。

use super::codes;
use super::error::RemoteError;
use crate::storage::db::open_user_db;
use chrono::Utc;
use rusqlite::params;
use std::path::Path;

/// `ssh_known_host` 表的信任记录（`(host, port)` 是查询键，不随行返回）。
#[derive(Debug, Clone)]
pub struct KnownHostRow {
    pub fingerprint: String,
    pub key_type: String,
}

/// 指纹判定结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostKeyStatus {
    /// 已信任且指纹一致。
    Trusted,
    /// 首次见到该主机（无记录）。
    Unknown,
    /// 有记录但指纹不一致（可能中间人，必须阻断）。
    Mismatch {
        stored_fingerprint: String,
        stored_key_type: String,
    },
}

fn db_err(op: &str, e: impl std::fmt::Display) -> RemoteError {
    RemoteError::new(
        codes::SSH_PROFILE_OP_FAILED,
        format!("known_hosts.{op}: {e}"),
    )
}

/// 查询 `(host, port)` 的已信任记录。
pub fn lookup(
    user_root: &Path,
    host: &str,
    port: u16,
) -> Result<Option<KnownHostRow>, RemoteError> {
    let conn = open_user_db(user_root).map_err(|e| db_err("open", e))?;
    let mut stmt = conn
        .prepare("SELECT fingerprint, key_type FROM ssh_known_host WHERE host = ?1 AND port = ?2")
        .map_err(|e| db_err("prepare", e))?;
    Ok(stmt
        .query_row(params![host, port as i64], |row| {
            Ok(KnownHostRow {
                fingerprint: row.get(0)?,
                key_type: row.get(1)?,
            })
        })
        .ok())
}

/// 信任（或更新信任）某主机指纹。`ssh_trust_host` 命令与"指纹变更后用户确认"
/// 都走这里：INSERT OR REPLACE 按 `(host, port)` 幂等。
pub fn trust(
    user_root: &Path,
    host: &str,
    port: u16,
    fingerprint: &str,
    key_type: &str,
) -> Result<(), RemoteError> {
    let conn = open_user_db(user_root).map_err(|e| db_err("open", e))?;
    conn.execute(
        "INSERT OR REPLACE INTO ssh_known_host (host, port, fingerprint, key_type, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            host,
            port as i64,
            fingerprint,
            key_type,
            Utc::now().to_rfc3339()
        ],
    )
    .map_err(|e| db_err("trust", e))?;
    Ok(())
}

/// 纯函数判定：存储记录 vs 服务器出示的指纹。
pub fn evaluate(stored: Option<&KnownHostRow>, presented_fingerprint: &str) -> HostKeyStatus {
    match stored {
        None => HostKeyStatus::Unknown,
        Some(row) if row.fingerprint == presented_fingerprint => HostKeyStatus::Trusted,
        Some(row) => HostKeyStatus::Mismatch {
            stored_fingerprint: row.fingerprint.clone(),
            stored_key_type: row.key_type.clone(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn row(fp: &str) -> KnownHostRow {
        KnownHostRow {
            fingerprint: fp.into(),
            key_type: "ssh-ed25519".into(),
        }
    }

    #[test]
    fn evaluate_unknown_when_no_record() {
        assert_eq!(evaluate(None, "SHA256:abc"), HostKeyStatus::Unknown);
    }

    #[test]
    fn evaluate_trusted_when_fingerprint_matches() {
        let stored = row("SHA256:abc");
        assert_eq!(
            evaluate(Some(&stored), "SHA256:abc"),
            HostKeyStatus::Trusted
        );
    }

    #[test]
    fn evaluate_mismatch_when_fingerprint_differs() {
        let stored = row("SHA256:old");
        match evaluate(Some(&stored), "SHA256:new") {
            HostKeyStatus::Mismatch {
                stored_fingerprint,
                stored_key_type,
            } => {
                assert_eq!(stored_fingerprint, "SHA256:old");
                assert_eq!(stored_key_type, "ssh-ed25519");
            }
            other => panic!("expected mismatch, got {other:?}"),
        }
    }

    #[test]
    fn trust_then_lookup_roundtrip_and_update() {
        let dir = tempdir().unwrap();
        assert!(lookup(dir.path(), "srv", 22).unwrap().is_none());

        trust(dir.path(), "srv", 22, "SHA256:first", "ssh-ed25519").unwrap();
        let got = lookup(dir.path(), "srv", 22).unwrap().expect("stored");
        assert_eq!(got.fingerprint, "SHA256:first");

        // 指纹变更后用户确认 → 覆盖更新（幂等，同键不产生第二行）。
        trust(dir.path(), "srv", 22, "SHA256:second", "ssh-ed25519").unwrap();
        let got = lookup(dir.path(), "srv", 22).unwrap().expect("stored");
        assert_eq!(got.fingerprint, "SHA256:second");

        // 不同端口是独立记录。
        assert!(lookup(dir.path(), "srv", 2222).unwrap().is_none());
    }
}
