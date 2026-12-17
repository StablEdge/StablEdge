//! 单测用的 [`CoreHost`] 假实现（只在 `cfg(test)` 编译）：临时用户目录、自己的作用域锁与对话索引锁、
//! 一个「当前」令牌。写守卫只比令牌是否相等，不等就按 `SCOPE_STALE` 拒绝（与生产口径同码）。

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::{Mutex, RwLock, RwLockReadGuard};

use super::CoreHost;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::SCOPE_STALE;
use crate::forge::store::{AccountStore, MemorySecretStore};
use crate::issues::mandate::Policy;
use crate::issues::model::{IssueCreateInput, IssueRecord};
use crate::issues::{lifecycle, store};
use crate::state::{AccountScopeSnapshot, AccountScopeToken};
use serde_json::json;

/// 当前令牌的代数；过期令牌用前一代。
const CURRENT_GENERATION: u64 = 2;
/// 假账号存储的用户作用域名。
const FAKE_USER_SCOPE: &str = "core-host-fake";

pub(crate) struct FakeHost {
    root: tempfile::TempDir,
    scope_lock: RwLock<()>,
    conversations: Mutex<()>,
    snapshot: AccountScopeSnapshot,
}

impl FakeHost {
    pub(crate) fn new() -> Self {
        Self {
            root: tempfile::tempdir().expect("tempdir"),
            scope_lock: RwLock::new(()),
            conversations: Mutex::new(()),
            snapshot: AccountScopeSnapshot {
                auth_tenant_id: "tenant-fake".into(),
                principal_key: "principal-fake".into(),
                storage_tenant_key: "st-fake".into(),
                storage_user_key: "su-fake".into(),
                ..AccountScopeSnapshot::default()
            },
        }
    }

    pub(crate) fn root(&self) -> &Path {
        self.root.path()
    }

    /// 当前有效的令牌。
    pub(crate) fn token(&self) -> AccountScopeToken {
        AccountScopeToken::from_snapshot(&self.snapshot, CURRENT_GENERATION)
    }

    /// 账号切换前签的旧令牌：写守卫一律拒。
    pub(crate) fn stale_token(&self) -> AccountScopeToken {
        AccountScopeToken::from_snapshot(&self.snapshot, CURRENT_GENERATION - 1)
    }

    /// 在假宿主的任务库里建一条本人负责的任务（不派发、不开对话）。
    pub(crate) fn seed_issue(&self) -> IssueRecord {
        let input: IssueCreateInput = serde_json::from_value(json!({
            "title": "seed",
            "description": "seed description",
            "acceptance": "seed acceptance",
            "priority": 1,
            "assigneeKind": "self",
            "mergeOnAccept": false,
            "links": [],
        }))
        .expect("issue input");
        let mut conn = crate::issues::service::open(self.root()).expect("issues db");
        lifecycle::create(&mut conn, &input, &Policy::current(), store::now_ms()).expect("create")
    }
}

async fn fake_guard<'a>(
    host: &'a FakeHost,
    token: &'a AccountScopeToken,
    operation: &'static str,
) -> CommandResult<RwLockReadGuard<'a, ()>> {
    let guard = host.scope_lock.read().await;
    if *token != host.token() {
        return Err(SerializableError::new(
            SCOPE_STALE,
            format!("写入所属账号作用域已失效（{operation}）"),
        ));
    }
    Ok(guard)
}

impl CoreHost for FakeHost {
    fn user_root(&self) -> PathBuf {
        self.root.path().to_path_buf()
    }

    fn write_guard<'a>(
        &'a self,
        token: &'a AccountScopeToken,
        operation: &'static str,
    ) -> impl Future<Output = CommandResult<RwLockReadGuard<'a, ()>>> + Send {
        fake_guard(self, token, operation)
    }

    fn conversations_lock(&self) -> &Mutex<()> {
        &self.conversations
    }

    fn forge_accounts(&self) -> AccountStore {
        AccountStore::new(
            self.root.path(),
            FAKE_USER_SCOPE.into(),
            Arc::new(MemorySecretStore::default()),
        )
    }
}
