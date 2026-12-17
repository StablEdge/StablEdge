//! 宿主 core 的依赖面：图形版命令（只在 gui 下编）和终端桥共用的业务主体（`*_core`）只经这里拿
//! 用户目录、账号写守卫、对话索引锁与代码托管账号存储，不直接摸 `AppState` 的字段。
//!
//! 生产实现就是 [`AppState`]（各方法只转调已有入口，行为与原命令一致）；单测换成
//! `core_host_fake::FakeHost`（临时目录 + 自己的锁 + 当前令牌），不必构造整份 `AppState`。
//!
//! 辅助：[`guarded`] 持写守卫跑一段异步写；[`issue_write`] 是任务库写操作的统一形状（写守卫 →
//! 阻塞线程池开库执行 → 广播任务变更）。

use std::future::Future;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use tokio::sync::{Mutex, RwLockReadGuard};

use super::issue_store::{announce, with_store};
use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::forge::store::AccountStore;
use crate::issues::codes::IssueError;
use crate::issues::model::IssueRecord;
use crate::state::{AccountScopeToken, AppState};

/// core 需要的宿主能力。`Sync`：core 的 future 跨 await 持有 `&Self`，要能在多线程运行时里跑。
pub(crate) trait CoreHost: Sync {
    /// 当前账号的用户数据目录（任务库、用户库都在这下面）。
    fn user_root(&self) -> PathBuf;

    /// 账号作用域写守卫：持作用域读锁并核令牌；令牌过期返回 `SCOPE_STALE`（含维护期 / 切换期的拒绝）。
    fn write_guard<'a>(
        &'a self,
        token: &'a AccountScopeToken,
        operation: &'static str,
    ) -> impl Future<Output = CommandResult<RwLockReadGuard<'a, ()>>> + Send;

    /// 对话索引锁：问题表写入与删除对话互斥。
    fn conversations_lock(&self) -> &Mutex<()>;

    /// 代码托管账号存储（回写视图显示发送身份用；只读，令牌不出这一层）。
    fn forge_accounts(&self) -> AccountStore;
}

impl CoreHost for AppState {
    fn user_root(&self) -> PathBuf {
        AppState::user_root(self)
    }

    fn write_guard<'a>(
        &'a self,
        token: &'a AccountScopeToken,
        operation: &'static str,
    ) -> impl Future<Output = CommandResult<RwLockReadGuard<'a, ()>>> + Send {
        account_write_guard(self, token, operation)
    }

    fn conversations_lock(&self) -> &Mutex<()> {
        &self.conversations_index_lock
    }

    fn forge_accounts(&self) -> AccountStore {
        AccountStore::keyring(
            &AppState::user_root(self),
            self.user_hash(),
            &self.keyring.service_name,
        )
    }
}

/// 持写守卫跑完 `run`（守卫在 `run` 结束后才放）。
pub(crate) async fn guarded<H, T, F>(
    host: &H,
    token: &AccountScopeToken,
    operation: &'static str,
    run: F,
) -> CommandResult<T>
where
    H: CoreHost,
    F: Future<Output = CommandResult<T>>,
{
    let _guard = host.write_guard(token, operation).await?;
    run.await
}

/// 任务库写操作：写守卫 → 开库执行 `f` → 广播这条任务（含提醒执行 / 验收会话认领投递）。
pub(crate) async fn issue_write<H, F>(
    host: &H,
    token: &AccountScopeToken,
    operation: &'static str,
    f: F,
) -> CommandResult<IssueRecord>
where
    H: CoreHost,
    F: FnOnce(&mut Connection, &Path) -> Result<IssueRecord, IssueError> + Send + 'static,
{
    let _guard = host.write_guard(token, operation).await?;
    let record = with_store(host.user_root(), f).await?;
    announce(&record);
    Ok(record)
}

#[cfg(test)]
#[path = "core_host_fake.rs"]
pub(crate) mod fake;

#[cfg(test)]
#[path = "core_host_tests.rs"]
mod tests;
