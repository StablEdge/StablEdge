//! 预览票据（结构文档 §2.2）：一次性、10 分钟过期、绑定 thread_id，全部在内存。
//!
//! 票据里缓存宿主自己解析、改名、校验过的最终 draft 和它的启动指纹；commit 只用这里的 draft
//! 写库，不信任 sidecar 再传的配置原文。无论兑现结果如何，票据一经取出即作废。

use super::super::types::McpServerDraft;
use super::constants::{INSTALL_PENDING_MAX, INSTALL_TOKEN_TTL};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

/// 进程内唯一的票据表（重启 / 切账号后旧票据自然失效：draft 只在内存）。
pub static INSTALL_TOKENS: LazyLock<InstallTokenStore> = LazyLock::new(InstallTokenStore::new);

/// 预览通过的一台服务器：最终 draft + 预览时算出的启动指纹。
#[derive(Debug, Clone, PartialEq)]
pub struct PendingServer {
    pub draft: McpServerDraft,
    pub fingerprint: String,
}

#[derive(Debug, Clone)]
struct Pending {
    thread_id: String,
    issued: Instant,
    servers: Vec<PendingServer>,
    /// 预览时冻结的宿主风险码并集（Q359 审批核验用）。
    host_risk_codes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Take {
    Valid(Vec<PendingServer>),
    Unknown,
    Expired,
    ThreadMismatch,
}

#[derive(Default)]
pub struct InstallTokenStore {
    pending: Mutex<HashMap<String, Pending>>,
}

impl InstallTokenStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 签发票据并冻结预览算出的风险码；挂起数超上限时淘汰最老的一张。
    pub fn issue_with_risk(
        &self,
        thread_id: &str,
        servers: Vec<PendingServer>,
        host_risk_codes: Vec<String>,
    ) -> String {
        let now = Instant::now();
        let mut pending = self.pending.lock().expect("install token lock poisoned");
        pending.retain(|_, item| now.duration_since(item.issued) < INSTALL_TOKEN_TTL);
        if pending.len() >= INSTALL_PENDING_MAX {
            let oldest = pending
                .iter()
                .min_by_key(|(_, item)| item.issued)
                .map(|(token, _)| token.clone());
            if let Some(oldest) = oldest {
                pending.remove(&oldest);
            }
        }
        let token = uuid::Uuid::new_v4().to_string();
        let item = Pending {
            thread_id: thread_id.to_owned(),
            issued: now,
            servers,
            host_risk_codes,
        };
        pending.insert(token.clone(), item);
        token
    }

    /// 取出并作废票据；`now` 可注入（测试过期）。
    pub fn take_at(&self, token: &str, thread_id: &str, now: Instant) -> Take {
        let removed = self
            .pending
            .lock()
            .expect("install token lock poisoned")
            .remove(token);
        let Some(item) = removed else {
            return Take::Unknown;
        };
        if now.duration_since(item.issued) >= INSTALL_TOKEN_TTL {
            return Take::Expired;
        }
        if item.thread_id != thread_id {
            return Take::ThreadMismatch;
        }
        Take::Valid(item.servers)
    }

    /// 只读取出未过期、属于本对话的服务器名与冻结风险码；不作废（审批登记 / 核验用）。
    pub fn peek(
        &self,
        token: &str,
        thread_id: &str,
        now: Instant,
    ) -> Option<(Vec<String>, Vec<String>)> {
        let pending = self.pending.lock().expect("install token lock poisoned");
        let item = pending.get(token)?;
        let live = now.duration_since(item.issued) < INSTALL_TOKEN_TTL;
        let names = || {
            item.servers
                .iter()
                .map(|server| server.draft.name.clone())
                .collect()
        };
        (live && item.thread_id == thread_id).then(|| (names(), item.host_risk_codes.clone()))
    }

    /// 票据是否还挂着（只读，不作废）。
    /// 测试探针：只供测试观察票据表（与 cli::install::token 同款），生产路径用 issue_with_risk / take_at / peek。
    #[cfg(test)]
    pub fn contains(&self, token: &str) -> bool {
        self.pending
            .lock()
            .expect("install token lock poisoned")
            .contains_key(token)
    }

    /// 测试探针：只供测试观察票据表（与 cli::install::token 同款），生产路径用 issue_with_risk / take_at / peek。
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.pending
            .lock()
            .expect("install token lock poisoned")
            .len()
    }

    /// 测试探针：只供测试观察票据表（与 cli::install::token 同款），生产路径用 issue_with_risk / take_at / peek。
    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(name: &str) -> PendingServer {
        PendingServer {
            draft: McpServerDraft::named(name),
            fingerprint: format!("fp-{name}"),
        }
    }

    #[test]
    fn token_is_one_shot_and_thread_bound() {
        let store = InstallTokenStore::new();
        let token = store.issue_with_risk("t1", vec![server("a")], Vec::new());
        assert_eq!(
            store.take_at(&token, "t1", Instant::now()),
            Take::Valid(vec![server("a")])
        );
        assert_eq!(
            store.take_at(&token, "t1", Instant::now()),
            Take::Unknown,
            "one shot"
        );
        let token = store.issue_with_risk("t1", vec![server("a")], Vec::new());
        assert_eq!(
            store.take_at(&token, "t2", Instant::now()),
            Take::ThreadMismatch
        );
        assert!(!store.contains(&token), "mismatch still burns the token");
    }

    #[test]
    fn peek_is_read_only_thread_bound_and_keeps_risk() {
        let store = InstallTokenStore::new();
        let risk = vec!["relative_command".to_owned()];
        let token = store.issue_with_risk("t1", vec![server("a"), server("b")], risk.clone());
        let now = Instant::now();
        let names = vec!["a".to_owned(), "b".to_owned()];
        assert_eq!(store.peek(&token, "t1", now), Some((names, risk)));
        assert_eq!(store.peek(&token, "t2", now), None);
        assert_eq!(store.peek(&token, "t1", now + INSTALL_TOKEN_TTL), None);
        assert!(store.contains(&token), "peek never burns the token");
    }

    #[test]
    fn token_expires_after_ttl() {
        let store = InstallTokenStore::new();
        let token = store.issue_with_risk("t1", vec![server("a")], Vec::new());
        let later = Instant::now() + INSTALL_TOKEN_TTL;
        assert_eq!(store.take_at(&token, "t1", later), Take::Expired);
    }

    #[test]
    fn pending_tokens_are_capped() {
        let store = InstallTokenStore::new();
        let first = store.issue_with_risk("t", Vec::new(), Vec::new());
        for _ in 0..INSTALL_PENDING_MAX {
            store.issue_with_risk("t", Vec::new(), Vec::new());
        }
        assert_eq!(store.len(), INSTALL_PENDING_MAX);
        assert!(!store.contains(&first));
    }
}
