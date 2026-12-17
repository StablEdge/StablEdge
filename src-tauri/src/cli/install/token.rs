//! 预览票据：一次性、10 分钟过期、绑定 thread_id，全部在内存（照 W3 `mcp::install::token`）。
//!
//! 票据里缓存宿主自己解析、校验过的安装计划（程序绝对路径 + 参数）；commit 重新解析一遍，
//! 与这里的计划逐字相同才执行。无论兑现结果如何，票据一经取出即作废。

use super::package::InstallMode;
use crate::mcp::install::constants::{INSTALL_PENDING_MAX, INSTALL_TOKEN_TTL};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

/// 进程内唯一的票据表（重启 / 切账号后旧票据自然失效）。
pub static CLI_INSTALL_TOKENS: LazyLock<CliInstallTokenStore> =
    LazyLock::new(CliInstallTokenStore::new);

/// 预览通过的一次安装：登记名、方式、包名、要执行的程序与参数。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingInstall {
    pub name: String,
    pub mode: InstallMode,
    pub package: String,
    pub program: String,
    pub args: Vec<String>,
}

impl PendingInstall {
    /// 冻结计划的哈希（审批票据绑定用）：方式、包名、程序、参数任一变化都会不同。
    pub fn plan_hash(&self) -> String {
        let plan = (
            format!("{:?}", self.mode),
            &self.package,
            &self.program,
            &self.args,
        );
        let bytes = serde_json::to_vec(&plan).expect("plan tuple always serializes");
        crate::mcp::sha256_hex(&bytes)
    }
}

#[derive(Debug, Clone)]
struct Pending {
    thread_id: String,
    issued: Instant,
    install: PendingInstall,
    /// 预览时冻结的宿主风险码（Q359 审批核验用，不信任 sidecar 回传）。
    host_risk_codes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Take {
    Valid(PendingInstall),
    Unknown,
    Expired,
    ThreadMismatch,
}

#[derive(Default)]
pub struct CliInstallTokenStore {
    pending: Mutex<HashMap<String, Pending>>,
}

impl CliInstallTokenStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// 签发票据并冻结预览算出的风险码；挂起数超上限时淘汰最老的一张。
    pub fn issue_with_risk(
        &self,
        thread_id: &str,
        install: PendingInstall,
        host_risk_codes: Vec<String>,
    ) -> String {
        let now = Instant::now();
        let mut pending = self
            .pending
            .lock()
            .expect("cli install token lock poisoned");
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
            install,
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
            .expect("cli install token lock poisoned")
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
        Take::Valid(item.install)
    }

    /// 只读取出未过期、属于本对话的计划与冻结风险码；不作废（审批登记 / 核验用）。
    pub fn peek(
        &self,
        token: &str,
        thread_id: &str,
        now: Instant,
    ) -> Option<(PendingInstall, Vec<String>)> {
        let pending = self
            .pending
            .lock()
            .expect("cli install token lock poisoned");
        let item = pending.get(token)?;
        let live = now.duration_since(item.issued) < INSTALL_TOKEN_TTL;
        (live && item.thread_id == thread_id)
            .then(|| (item.install.clone(), item.host_risk_codes.clone()))
    }

    /// 票据是否还挂着（只读，不作废）。
    #[cfg(test)]
    pub fn contains(&self, token: &str) -> bool {
        self.pending
            .lock()
            .expect("cli install token lock poisoned")
            .contains_key(token)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.pending
            .lock()
            .expect("cli install token lock poisoned")
            .len()
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn install(name: &str) -> PendingInstall {
        PendingInstall {
            name: name.to_owned(),
            mode: InstallMode::Pip,
            package: name.to_owned(),
            program: "C:\\Python\\python.exe".to_owned(),
            args: vec![name.to_owned()],
        }
    }

    #[test]
    fn token_is_one_shot_and_thread_bound() {
        let store = CliInstallTokenStore::new();
        let token = store.issue_with_risk("t1", install("a"), Vec::new());
        assert_eq!(
            store.take_at(&token, "t1", Instant::now()),
            Take::Valid(install("a"))
        );
        assert_eq!(store.take_at(&token, "t1", Instant::now()), Take::Unknown);
        let token = store.issue_with_risk("t1", install("a"), Vec::new());
        assert_eq!(
            store.take_at(&token, "t2", Instant::now()),
            Take::ThreadMismatch
        );
        assert!(!store.contains(&token), "mismatch still burns the token");
    }

    #[test]
    fn plan_hash_tracks_every_plan_field() {
        let base = install("a");
        let mut other = base.clone();
        other.args.push("--extra".into());
        assert_eq!(base.plan_hash(), install("a").plan_hash());
        assert_ne!(base.plan_hash(), other.plan_hash());
        let mut mode = base.clone();
        mode.mode = InstallMode::Winget;
        assert_ne!(base.plan_hash(), mode.plan_hash());
    }

    #[test]
    fn peek_is_read_only_thread_bound_and_keeps_risk() {
        let store = CliInstallTokenStore::new();
        let risk = vec!["runs_install_scripts".to_owned()];
        let token = store.issue_with_risk("t1", install("a"), risk.clone());
        let now = Instant::now();
        assert_eq!(store.peek(&token, "t1", now), Some((install("a"), risk)));
        assert_eq!(store.peek(&token, "t2", now), None);
        assert_eq!(store.peek(&token, "t1", now + INSTALL_TOKEN_TTL), None);
        assert!(store.contains(&token), "peek never burns the token");
    }

    #[test]
    fn token_expires_after_ttl_and_pending_is_capped() {
        let store = CliInstallTokenStore::new();
        let token = store.issue_with_risk("t1", install("a"), Vec::new());
        let later = Instant::now() + INSTALL_TOKEN_TTL;
        assert_eq!(store.take_at(&token, "t1", later), Take::Expired);
        let first = store.issue_with_risk("t", install("x"), Vec::new());
        for _ in 0..INSTALL_PENDING_MAX {
            store.issue_with_risk("t", install("y"), Vec::new());
        }
        assert_eq!(store.len(), INSTALL_PENDING_MAX);
        assert!(!store.contains(&first));
    }
}
