//! 密码保管箱存储层：`browser_credentials.db` 的 schema 迁移、AES-256-GCM 加解密与
//! 按 `owner` 隔离的 CRUD。Tauri command（用户保管箱）与 agent 浏览器服务
//! （`owner = agent` 的自有账号）共用本层；本层不感知 Tauri / HTTP。
//!
//! schema v2 在 v1 基础上加三列：
//! - `owner`：`user`（用户录入，默认）/ `agent`（agent 自有账号）；
//! - `identity_id`：所属浏览器身份（预留，当前恒 `default`）；
//! - `verified`：agent 注册流程生成的密码在成功登录前为 `0`。
//!
//! schema v3 增加每行 `key_id/key_version` 与可恢复的重加密 journal。

pub use super::crypto::generate_strong_password;
use super::crypto::{decrypt_password, encrypt_password};
use aes_gcm::aead::KeyInit;
use aes_gcm::{Aes256Gcm, Key};
use rusqlite::{params, Connection};
use serde::Serialize;
use specta::Type;
use std::path::Path;

pub mod domain;
pub mod pick;
mod rekey;

/// 用户录入的账号。
pub const OWNER_USER: &str = "user";
/// agent 自有账号（登录态共享关闭时使用）。
pub const OWNER_AGENT: &str = "agent";
/// 默认浏览器身份 id。
pub const DEFAULT_IDENTITY: &str = "default";

const APP_META_KEY_SCHEMA_VERSION: &str = "schema_version";
const APP_META_KEY_ACTIVE_KEY_ID: &str = "active_key_id";
const LEGACY_KEY_ID: &str = "legacy_global";
pub(crate) const CURRENT_SCHEMA_VERSION: u32 = 3;
pub(crate) const CREDENTIAL_DB_FILE: &str = "browser_credentials.db";

/// 存储层错误；command 层映射为 `SerializableError`，服务层映射为领域错误。
#[derive(Debug)]
pub enum StoreError {
    DbOpen(String),
    Migration(String),
    Query(String),
    Write(String),
    NotFound,
    Crypto(String),
    Validation(String),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StoreError::DbOpen(m) => write!(f, "打开密码保管箱数据库失败: {m}"),
            StoreError::Migration(m) => write!(f, "browser_credentials.db schema 迁移失败: {m}"),
            StoreError::Query(m) => write!(f, "查询保管箱失败: {m}"),
            StoreError::Write(m) => write!(f, "写入保管箱失败: {m}"),
            StoreError::NotFound => write!(f, "记录不存在"),
            StoreError::Crypto(m) => write!(f, "保管箱加解密失败: {m}"),
            StoreError::Validation(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for StoreError {}

/// 保管箱列表行：**不含密码明文 / 密文**。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCredentialSummary {
    pub id: String,
    pub domain: String,
    pub username: String,
    pub owner: String,
    pub verified: bool,
    pub updated_at: i64,
}

/// 解密后的账号（只在 Rust 调用栈内短暂存在）。
pub struct CredentialSecret {
    pub id: String,
    pub username: String,
    pub password: String,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn normalize_owner(owner: Option<&str>) -> Result<&'static str, StoreError> {
    match owner.map(str::trim) {
        None | Some("") | Some(OWNER_USER) => Ok(OWNER_USER),
        Some(OWNER_AGENT) => Ok(OWNER_AGENT),
        Some(other) => Err(StoreError::Validation(format!("未知的 owner: {other}"))),
    }
}

fn read_schema_version(conn: &Connection) -> rusqlite::Result<u32> {
    let table_exists: bool = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='app_meta'",
        [],
        |row| row.get::<_, i64>(0).map(|n| n > 0),
    )?;
    if !table_exists {
        return Ok(0);
    }
    let version: Option<String> = conn
        .query_row(
            "SELECT value FROM app_meta WHERE key = ?1",
            params![APP_META_KEY_SCHEMA_VERSION],
            |row| row.get::<_, String>(0),
        )
        .ok();
    Ok(version.and_then(|s| s.parse::<u32>().ok()).unwrap_or(0))
}

fn write_schema_version(conn: &Connection, version: u32) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO app_meta (key, value) VALUES (?1, ?2)",
        params![APP_META_KEY_SCHEMA_VERSION, version.to_string()],
    )?;
    Ok(())
}

pub(crate) fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let current = read_schema_version(conn)?;
    if current > CURRENT_SCHEMA_VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }
    if current < 1 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS app_meta (
                 key   TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS browser_credentials (
                 id                TEXT PRIMARY KEY,
                 domain            TEXT NOT NULL,
                 username          TEXT NOT NULL,
                 password_cipher   TEXT NOT NULL,
                 created_at        INTEGER NOT NULL,
                 updated_at        INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_browser_credentials_domain
                 ON browser_credentials(domain);",
        )?;
        write_schema_version(conn, 1)?;
    }
    if read_schema_version(conn)? < 2 {
        conn.execute_batch(&format!(
            "ALTER TABLE browser_credentials ADD COLUMN owner TEXT NOT NULL DEFAULT '{OWNER_USER}';
             ALTER TABLE browser_credentials ADD COLUMN identity_id TEXT NOT NULL DEFAULT '{DEFAULT_IDENTITY}';
             ALTER TABLE browser_credentials ADD COLUMN verified INTEGER NOT NULL DEFAULT 1;
             CREATE INDEX IF NOT EXISTS idx_browser_credentials_domain_owner
                 ON browser_credentials(domain, owner);"
        ))?;
        write_schema_version(conn, 2)?;
    }
    if read_schema_version(conn)? < 3 {
        let transaction = conn.unchecked_transaction()?;
        transaction.execute_batch(
            "ALTER TABLE browser_credentials
                 ADD COLUMN key_id TEXT NOT NULL DEFAULT 'legacy_global';
             ALTER TABLE browser_credentials
                 ADD COLUMN key_version INTEGER NOT NULL DEFAULT 1;
             CREATE TABLE IF NOT EXISTS vault_rekey_journal (
                 singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                 source_key_id TEXT NOT NULL,
                 target_key_id TEXT NOT NULL,
                 last_row_id TEXT,
                 state TEXT NOT NULL CHECK (state IN ('applying', 'verified', 'complete')),
                 updated_at INTEGER NOT NULL
             );",
        )?;
        write_schema_version(&transaction, 3)?;
        transaction.commit()?;
    }
    debug_assert_eq!(read_schema_version(conn)?, CURRENT_SCHEMA_VERSION);
    Ok(())
}

const SUMMARY_COLUMNS: &str = "id, domain, username, owner, verified, updated_at";

fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<BrowserCredentialSummary> {
    Ok(BrowserCredentialSummary {
        id: row.get(0)?,
        domain: row.get(1)?,
        username: row.get(2)?,
        owner: row.get(3)?,
        verified: row.get::<_, i64>(4)? != 0,
        updated_at: row.get(5)?,
    })
}

/// 已打开的保管箱（连接 + 主密钥派生的 cipher）。
pub struct Vault {
    conn: Connection,
    cipher: Aes256Gcm,
    active_key_id: String,
    legacy_cipher: Option<Aes256Gcm>,
}

impl Vault {
    /// 打开（必要时迁移）保管箱。`key` 来自 OS keyring。
    #[cfg(test)]
    pub fn open(user_root: &Path, key: &[u8; 32]) -> Result<Self, StoreError> {
        let conn = Connection::open(user_root.join(CREDENTIAL_DB_FILE))
            .map_err(|e| StoreError::DbOpen(e.to_string()))?;
        migrate(&conn).map_err(|e| StoreError::Migration(e.to_string()))?;
        Ok(Self {
            conn,
            cipher: Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key)),
            active_key_id: LEGACY_KEY_ID.to_owned(),
            legacy_cipher: None,
        })
    }

    pub fn open_with_rekey(
        user_root: &Path,
        active_key_id: &str,
        active_key: &[u8; 32],
        legacy_key: Option<&[u8; 32]>,
    ) -> Result<Self, StoreError> {
        let conn = Connection::open(user_root.join(CREDENTIAL_DB_FILE))
            .map_err(|error| StoreError::DbOpen(error.to_string()))?;
        conn.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
            .map_err(|error| StoreError::DbOpen(error.to_string()))?;
        migrate(&conn).map_err(|error| StoreError::Migration(error.to_string()))?;
        let mut vault = Self {
            conn,
            cipher: Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(active_key)),
            active_key_id: active_key_id.to_owned(),
            legacy_cipher: legacy_key.map(|key| Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(key))),
        };
        vault.resume_rekey()?;
        Ok(vault)
    }

    /// 列出某 owner 的全部条目（不含密码），按更新时间倒序。
    pub fn list(&self, owner: &str) -> Result<Vec<BrowserCredentialSummary>, StoreError> {
        let mut stmt = self
            .conn
            .prepare(&format!(
                "SELECT {SUMMARY_COLUMNS} FROM browser_credentials WHERE owner = ?1 ORDER BY updated_at DESC"
            ))
            .map_err(|e| StoreError::Query(e.to_string()))?;
        let rows = stmt
            .query_map(params![owner], row_to_summary)
            .map_err(|e| StoreError::Query(e.to_string()))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| StoreError::Query(e.to_string()))
    }

    /// 按域名查找某 owner 的同站点条目（规则见 [`domain`]：完全相同优先，`www.` 变体与
    /// 未写端口的条目随后）。写入与读取共用同一套规范化，旧的未规范化行也能命中。
    pub fn find_for_domain(
        &self,
        domain: &str,
        owner: &str,
    ) -> Result<Vec<BrowserCredentialSummary>, StoreError> {
        Ok(domain::rank_matches(self.list(owner)?, domain))
    }

    /// 新增或整条覆盖更新。`id` 为空时先找同 (域名, owner, 用户名) 的已有行覆盖（[`pick`]），没有才新建。
    pub fn upsert(
        &self,
        id: Option<&str>,
        domain: &str,
        username: &str,
        password: &str,
        owner: &str,
        verified: bool,
    ) -> Result<BrowserCredentialSummary, StoreError> {
        let domain = domain::normalize_credential_domain(domain);
        let username = username.trim().to_string();
        if domain.is_empty() || username.is_empty() || password.is_empty() {
            return Err(StoreError::Validation(
                "域名 / 用户名 / 密码均不能为空".into(),
            ));
        }
        let password_cipher = encrypt_password(&self.cipher, password)?;
        let now = now_ms();
        let verified_i = i64::from(verified);
        let target = self.upsert_target(id, &domain, &username, owner)?;
        let record_id = match target.as_deref() {
            Some(existing) => {
                let affected = self
                    .conn
                    .execute(
                        "UPDATE browser_credentials
                         SET domain = ?1, username = ?2, password_cipher = ?3, updated_at = ?4,
                             owner = ?5, verified = ?6, key_id = ?8, key_version = 2
                         WHERE id = ?7",
                        params![
                            domain,
                            username,
                            password_cipher,
                            now,
                            owner,
                            verified_i,
                            existing,
                            self.active_key_id
                        ],
                    )
                    .map_err(|e| StoreError::Write(e.to_string()))?;
                if affected == 0 {
                    return Err(StoreError::NotFound);
                }
                existing.to_string()
            }
            None => {
                let new_id = uuid::Uuid::new_v4().to_string();
                self.conn
                    .execute(
                        "INSERT INTO browser_credentials
                             (id, domain, username, password_cipher, created_at, updated_at, owner,
                              identity_id, verified, key_id, key_version)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7, ?8, ?9, 2)",
                        params![
                            new_id,
                            domain,
                            username,
                            password_cipher,
                            now,
                            owner,
                            DEFAULT_IDENTITY,
                            verified_i,
                            self.active_key_id
                        ],
                    )
                    .map_err(|e| StoreError::Write(e.to_string()))?;
                new_id
            }
        };
        Ok(BrowserCredentialSummary {
            id: record_id,
            domain,
            username,
            owner: owner.to_string(),
            verified,
            updated_at: now,
        })
    }

    /// 删除一条记录。
    pub fn delete(&self, id: &str) -> Result<(), StoreError> {
        let affected = self
            .conn
            .execute("DELETE FROM browser_credentials WHERE id = ?1", params![id])
            .map_err(|e| StoreError::Write(e.to_string()))?;
        if affected == 0 {
            return Err(StoreError::NotFound);
        }
        Ok(())
    }

    /// 标记验证状态（agent 注册流程：首次成功登录后置 `true`）。
    pub fn set_verified(&self, id: &str, verified: bool) -> Result<(), StoreError> {
        self.conn
            .execute(
                "UPDATE browser_credentials SET verified = ?1, updated_at = ?2 WHERE id = ?3",
                params![i64::from(verified), now_ms(), id],
            )
            .map_err(|e| StoreError::Write(e.to_string()))?;
        Ok(())
    }

    /// 解密指定条目。
    pub fn secret(&self, id: &str) -> Result<CredentialSecret, StoreError> {
        let (username, password_cipher, key_id): (String, String, String) = self
            .conn
            .query_row(
                "SELECT username, password_cipher, key_id
                 FROM browser_credentials WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|_| StoreError::NotFound)?;
        let cipher = self.cipher_for(&key_id)?;
        Ok(CredentialSecret {
            id: id.to_string(),
            username,
            password: decrypt_password(cipher, &password_cipher)?,
        })
    }

    fn cipher_for(&self, key_id: &str) -> Result<&Aes256Gcm, StoreError> {
        if key_id == self.active_key_id {
            return Ok(&self.cipher);
        }
        if key_id == LEGACY_KEY_ID {
            return self
                .legacy_cipher
                .as_ref()
                .or_else(|| (self.active_key_id == LEGACY_KEY_ID).then_some(&self.cipher))
                .ok_or_else(|| StoreError::Crypto("缺少 legacy vault read key".to_owned()));
        }
        Err(StoreError::Crypto(format!("未知的 vault key_id: {key_id}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_key() -> [u8; 32] {
        let mut key = [0u8; 32];
        rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut key);
        key
    }

    #[test]
    fn migrates_v1_db_to_current_preserving_rows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CREDENTIAL_DB_FILE);
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO app_meta VALUES ('schema_version', '1');
                 CREATE TABLE browser_credentials (
                     id TEXT PRIMARY KEY, domain TEXT NOT NULL, username TEXT NOT NULL,
                     password_cipher TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 INSERT INTO browser_credentials VALUES ('old', 'example.com', 'alice', 'x', 1, 1);",
            )
            .unwrap();
        }
        let vault = Vault::open(dir.path(), &test_key()).unwrap();
        assert_eq!(
            read_schema_version(&vault.conn).unwrap(),
            CURRENT_SCHEMA_VERSION
        );
        let users = vault.list(OWNER_USER).unwrap();
        assert_eq!(users.len(), 1);
        assert_eq!(users[0].owner, OWNER_USER);
        assert!(users[0].verified);
        assert!(vault.list(OWNER_AGENT).unwrap().is_empty());
    }

    #[test]
    fn newer_schema_fails_closed_without_rewriting_version() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CREDENTIAL_DB_FILE);
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO app_meta VALUES ('schema_version', '999');",
        )
        .unwrap();
        drop(conn);

        assert!(Vault::open(dir.path(), &test_key()).is_err());
        let raw = Connection::open(path).unwrap();
        assert_eq!(read_schema_version(&raw).unwrap(), 999);
    }

    #[test]
    fn owner_isolation_and_secret_lookup() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path(), &test_key()).unwrap();
        vault
            .upsert(None, "Example.com", "user1", "pw-user", OWNER_USER, true)
            .unwrap();
        let agent = vault
            .upsert(None, "example.com", "bot", "pw-agent", OWNER_AGENT, false)
            .unwrap();
        assert!(!agent.verified);

        assert_eq!(
            vault
                .find_for_domain("example.com", OWNER_USER)
                .unwrap()
                .len(),
            1
        );
        let secret = vault
            .secret_for_domain("example.com", OWNER_AGENT)
            .unwrap()
            .unwrap();
        assert_eq!(secret.username, "bot");
        assert_eq!(secret.password, "pw-agent");
        assert!(vault
            .secret_for_domain("other.org", OWNER_AGENT)
            .unwrap()
            .is_none());

        vault.set_verified(&agent.id, true).unwrap();
        assert!(vault.list(OWNER_AGENT).unwrap()[0].verified);

        vault.delete(&agent.id).unwrap();
        assert!(matches!(vault.delete(&agent.id), Err(StoreError::NotFound)));
        assert!(vault.list(OWNER_AGENT).unwrap().is_empty());
    }

    #[test]
    fn scoped_rekey_preserves_rows_and_rejects_another_account_key() {
        let dir = tempfile::tempdir().unwrap();
        let legacy_key = test_key();
        let created = {
            let vault = Vault::open(dir.path(), &legacy_key).unwrap();
            vault
                .upsert(None, "example.com", "alice", "secret", OWNER_USER, true)
                .unwrap()
        };
        let account_key = test_key();
        let key_id = "tenant:p2_account:browser_vault:default:master:v2";
        let vault =
            Vault::open_with_rekey(dir.path(), key_id, &account_key, Some(&legacy_key)).unwrap();
        assert_eq!(vault.secret(&created.id).unwrap().password, "secret");
        let stored_key_id: String = vault
            .conn
            .query_row(
                "SELECT key_id FROM browser_credentials WHERE id=?1",
                [&created.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_key_id, key_id);
        let state: String = vault
            .conn
            .query_row(
                "SELECT state FROM vault_rekey_journal WHERE singleton=1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(state, "complete");
        drop(vault);

        let other_key = test_key();
        assert!(Vault::open_with_rekey(dir.path(), "other-key", &other_key, None).is_err());
    }

    #[test]
    fn upsert_validates_and_updates_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path(), &test_key()).unwrap();
        assert!(matches!(
            vault.upsert(None, "", "u", "p", OWNER_USER, true),
            Err(StoreError::Validation(_))
        ));
        let created = vault
            .upsert(None, "a.com", "u", "p", OWNER_USER, true)
            .unwrap();
        let updated = vault
            .upsert(Some(&created.id), "a.com", "u2", "p2", OWNER_USER, true)
            .unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(vault.secret(&created.id).unwrap().password, "p2");
        assert!(matches!(
            vault.upsert(Some("missing"), "a.com", "u", "p", OWNER_USER, true),
            Err(StoreError::NotFound)
        ));
    }

    #[test]
    fn owner_normalization() {
        assert_eq!(normalize_owner(None).unwrap(), OWNER_USER);
        assert_eq!(normalize_owner(Some("agent")).unwrap(), OWNER_AGENT);
        assert!(normalize_owner(Some("root")).is_err());
    }
}
