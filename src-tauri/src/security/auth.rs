use crate::security::error::SecurityError;
pub use crate::security::identity_scope::{ScopeHints, SessionUsernameLookup};
use crate::storage::db::open_system_db;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::path::PathBuf;

// 账号身份切换只有团队版走（Me 无登录），Me 档里 set/clear_active_identity 不会被调到。
#[cfg_attr(feature = "me", allow(dead_code))]
mod identity;

pub(super) const AUTH_FILE: &str = "auth.json";
const DEFAULT_USERNAME: &str = "admin";
pub(super) const DEFAULT_PASSWORD: &str = "admin123";

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AuthAccount {
    pub username: String,
    pub password_hash: String,
    #[serde(default)]
    pub user_id: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct ActiveIdentity {
    pub backend_user_id: String,
    pub tenant_id: String,
    pub scope_user_id: String,
    pub scope_tenant_id: String,
    pub claimed_at: String,
    #[serde(default)]
    pub auth_issuer: Option<String>,
    #[serde(default)]
    pub principal_kind: Option<crate::security::principal::PrincipalKind>,
    #[serde(default)]
    pub principal_key: Option<String>,
    #[serde(default)]
    pub storage_tenant_key: Option<String>,
    #[serde(default)]
    pub storage_user_key: Option<String>,
    #[serde(default)]
    pub hash_version: Option<u8>,
}

pub struct AuthManager {
    config_dir: PathBuf,
}

/// 账号目录名推导与安装器外壳共用（回退分支依赖 `DefaultHasher`，两边必须同一份代码）。
pub use stabledge_storage_locator::user_id_to_hash;

pub(super) const DEVICE_ID_FILE: &str = "device_id";

/// Generate or load a stable device fingerprint.
/// SHA-256(hostname + os_username + config_dir path), persisted in `system.db`.
pub fn get_device_id(config_dir: &std::path::Path) -> String {
    if let Ok(conn) = open_system_db(config_dir) {
        if let Ok(Some(existing)) = conn
            .query_row(
                "SELECT device_id FROM device ORDER BY created_at LIMIT 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
        {
            if !existing.trim().is_empty() {
                return existing;
            }
        }

        let device_id =
            legacy_device_id(config_dir).unwrap_or_else(|| generate_device_id(config_dir));
        let now = Utc::now().to_rfc3339();
        if let Err(e) = conn.execute(
            "INSERT OR REPLACE INTO device (device_id, created_at) VALUES (?1, ?2)",
            params![device_id, now],
        ) {
            tracing::warn!("Failed to persist device_id to system.db: {}", e);
        }
        return device_id;
    }

    tracing::warn!("Failed to open system.db for device_id; using derived fallback");
    generate_device_id(config_dir)
}

fn legacy_device_id(config_dir: &std::path::Path) -> Option<String> {
    let device_path = config_dir.join(DEVICE_ID_FILE);
    let trimmed = std::fs::read_to_string(&device_path)
        .ok()?
        .trim()
        .to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn generate_device_id(config_dir: &std::path::Path) -> String {
    let hostname = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "unknown-host".to_string());
    let username = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "unknown-user".to_string());
    let install_path = config_dir.to_string_lossy().to_string();

    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(hostname.as_bytes());
    hasher.update(b"|");
    hasher.update(username.as_bytes());
    hasher.update(b"|");
    hasher.update(install_path.as_bytes());
    let result = hasher.finalize();

    let device_id: String = result
        .iter()
        .take(16)
        .fold(String::with_capacity(32), |mut acc, b| {
            let _ = write!(acc, "{:02x}", b);
            acc
        });

    tracing::info!("Generated device_id for system.db: {}", device_id);
    device_id
}

impl AuthManager {
    pub fn new(config_dir: PathBuf) -> Self {
        Self { config_dir }
    }

    fn auth_file_path(&self) -> PathBuf {
        self.config_dir.join(AUTH_FILE)
    }

    pub fn device_id(&self) -> String {
        get_device_id(&self.config_dir)
    }

    pub fn get_user_id(&self) -> Result<String, SecurityError> {
        self.ensure_default_account()?;
        self.load_account_from_db()?
            .map(|account| account.user_id)
            .ok_or_else(|| SecurityError::Validation("Auth not configured".into()))
    }

    pub fn ensure_default_account(&self) -> Result<(), SecurityError> {
        if self.load_account_from_db()?.is_some() {
            return Ok(());
        }

        let account = self
            .load_legacy_account()?
            .map(Ok)
            .unwrap_or_else(|| self.default_account())?;
        self.upsert_account(&account)?;

        tracing::info!(
            "Ensured auth account in system.db: {} (user_id: {})",
            account.username,
            account.user_id
        );
        Ok(())
    }

    fn load_account_from_db(&self) -> Result<Option<AuthAccount>, SecurityError> {
        let conn = open_system_db(&self.config_dir)
            .map_err(|e| SecurityError::Validation(format!("open system.db: {e}")))?;
        conn.query_row(
            "SELECT username, password_hash, user_id FROM user \
             WHERE username IS NOT NULL AND password_hash IS NOT NULL AND password_hash != '' \
             ORDER BY created_at LIMIT 1",
            [],
            |row| {
                Ok(AuthAccount {
                    username: row.get(0)?,
                    password_hash: row.get(1)?,
                    user_id: row.get(2)?,
                })
            },
        )
        .optional()
        .map_err(|e| SecurityError::Validation(format!("read auth account: {e}")))
    }

    fn load_legacy_account(&self) -> Result<Option<AuthAccount>, SecurityError> {
        let path = self.auth_file_path();
        if !path.exists() {
            return Ok(None);
        }
        let content = std::fs::read_to_string(&path).map_err(SecurityError::Io)?;
        let mut account: AuthAccount =
            serde_json::from_str(&content).map_err(|e| SecurityError::Validation(e.to_string()))?;
        if account.user_id.is_empty() {
            account.user_id = uuid::Uuid::new_v4().to_string();
        }
        Ok(Some(account))
    }

    fn default_account(&self) -> Result<AuthAccount, SecurityError> {
        let hash = bcrypt::hash(DEFAULT_PASSWORD, bcrypt::DEFAULT_COST)
            .map_err(|e| SecurityError::Validation(format!("bcrypt error: {}", e)))?;
        Ok(AuthAccount {
            username: DEFAULT_USERNAME.to_string(),
            password_hash: hash,
            user_id: uuid::Uuid::new_v4().to_string(),
        })
    }

    fn upsert_account(&self, account: &AuthAccount) -> Result<(), SecurityError> {
        let conn = open_system_db(&self.config_dir)
            .map_err(|e| SecurityError::Validation(format!("open system.db: {e}")))?;
        let user_hash = user_id_to_hash(&account.user_id);
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO user (user_id, user_hash, created_at, username, password_hash) \
             VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(user_id) DO UPDATE SET \
               user_hash=excluded.user_hash, \
               username=excluded.username, \
               password_hash=excluded.password_hash",
            params![
                account.user_id,
                user_hash,
                now,
                account.username,
                account.password_hash
            ],
        )
        .map_err(|e| SecurityError::Validation(format!("write auth account: {e}")))?;
        Ok(())
    }
}
