//! 替换预览 token 的一次性存储（进程内单例）。
//!
//! Token 是随机生成、服务端持有真值的"不可伪造"凭据：apply 阶段必须提供
//! 与预览时完全一致的 token 才能拿到候选文件集合与替换参数；前端**不能**
//! 自行拼装/重放旧 token 影响其它工作区/查询（因为 token 与预览时的全部
//! 上下文绑定，且过期即失效）。

use super::super::constants::REPLACE_TOKEN_TTL_MS;
use super::super::resolve::ResolvedWorkspace;
use std::collections::HashMap;
use std::sync::OnceLock;
use tokio::sync::Mutex;

#[derive(Clone)]
pub struct PreviewFileRecord {
    pub content_hash: String,
    pub mtime_ms: i64,
}

pub struct PreviewRecord {
    pub workspace: ResolvedWorkspace,
    pub query: String,
    pub replacement: String,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
    pub files: HashMap<String, PreviewFileRecord>,
    pub expires_at_ms: i64,
}

fn store() -> &'static Mutex<HashMap<String, PreviewRecord>> {
    static STORE: OnceLock<Mutex<HashMap<String, PreviewRecord>>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// 生成 32 字节 CSPRNG token（十六进制展示，64 字符），足够不可猜测/不可伪造。
pub fn generate_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    to_hex(&bytes)
}

pub fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(data);
    to_hex(&digest)
}

/// 存入一条预览记录，返回过期时间（毫秒）。
pub async fn insert(token: String, record: PreviewRecord) -> i64 {
    let expires_at = record.expires_at_ms;
    store().lock().await.insert(token, record);
    expires_at
}

/// `take` 失败原因，供命令层映射到不同错误码/消息。
pub enum TakeError {
    NotFound,
    Expired,
}

/// 取出并移除一条记录（apply 是一次性消费；同一 token 不可重复 apply）。
/// 过期记录同样从存储中移除，但作为 `Expired` 而非 `NotFound` 返回，便于
/// 前端展示"请重新预览"而不是笼统的"无效 token"。
pub async fn take(token: &str) -> Result<PreviewRecord, TakeError> {
    let mut guard = store().lock().await;
    match guard.remove(token) {
        None => Err(TakeError::NotFound),
        Some(record) if record.expires_at_ms < now_ms() => Err(TakeError::Expired),
        Some(record) => Ok(record),
    }
}

pub fn ttl_expiry() -> i64 {
    now_ms() + REPLACE_TOKEN_TTL_MS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_token_produces_64_hex_chars() {
        let t = generate_token();
        assert_eq!(t.len(), 64);
        assert!(t.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn generate_token_is_not_trivially_repeated() {
        assert_ne!(generate_token(), generate_token());
    }

    #[test]
    fn sha256_hex_is_deterministic_and_64_chars() {
        let a = sha256_hex(b"hello");
        let b = sha256_hex(b"hello");
        assert_eq!(a, b);
        assert_eq!(a.len(), 64);
    }

    #[tokio::test]
    async fn take_removes_entry_and_only_returns_once() {
        let token = "test-token-unique-1".to_string();
        let record = PreviewRecord {
            workspace: ResolvedWorkspace::Local {
                root: std::path::PathBuf::from("/tmp"),
            },
            query: "q".into(),
            replacement: "r".into(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
            files: HashMap::new(),
            expires_at_ms: ttl_expiry(),
        };
        insert(token.clone(), record).await;
        assert!(take(&token).await.is_ok());
        assert!(matches!(take(&token).await, Err(TakeError::NotFound)));
    }

    #[tokio::test]
    async fn take_rejects_expired_record() {
        let token = "test-token-unique-2".to_string();
        let record = PreviewRecord {
            workspace: ResolvedWorkspace::Local {
                root: std::path::PathBuf::from("/tmp"),
            },
            query: "q".into(),
            replacement: "r".into(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
            files: HashMap::new(),
            expires_at_ms: now_ms() - 1,
        };
        insert(token.clone(), record).await;
        assert!(matches!(take(&token).await, Err(TakeError::Expired)));
    }
}
