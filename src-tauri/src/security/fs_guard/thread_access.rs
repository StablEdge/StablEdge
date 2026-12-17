//! 对话级文件访问范围在 `FileSecurityGuard` 里的唯一判定口（状态在 `crate::thread_access_scope`）。
//!
//! 谁按哪个值判：
//! - 带对话 id 的调用（Agent 的文件工具、终端、作用域查询；定时任务、远端控制的对话各用自己的
//!   id）→ 先看这个对话的覆盖，没有才用全局。
//! - 隔离工作树里的子代理发来的是 `worktree-…` 作用域 id → 折回父对话再查，与父对话同值。
//!   不在隔离工作树里的子代理本来就用父对话的 id。
//! - 不带对话 id、空串、父对话为空（用户分支工作树）→ 全局。界面侧的文件命令都属于这一类。
//! - 覆盖读不出来 → 受限，不管全局是什么。
use super::*;
use crate::security::subagent_report;
use crate::thread_access_scope::effective::{lookup, Lookup};
use crate::thread_access_scope::ScopeValue;

/// 纯判定，[`FileSecurityGuard::access_scope_for_thread`] 的全部规则；`owner_of` 把调用方 id
/// 折成拥有它的对话，`find` 查这个对话的覆盖。
pub(super) fn decide(
    thread_id: Option<&str>,
    global: ScopeValue,
    owner_of: impl Fn(&str) -> String,
    find: impl Fn(&str) -> Lookup,
) -> ScopeValue {
    let Some(caller) = thread_id.map(str::trim).filter(|id| !id.is_empty()) else {
        return global;
    };
    let owner = owner_of(caller);
    if owner.trim().is_empty() {
        return global;
    }
    find(&owner).resolve(global)
}

impl FileSecurityGuard {
    /// 这次调用按哪个访问范围判（规则见本文件头）。
    pub fn access_scope_for_thread(&self, thread_id: Option<&str>) -> AccessScope {
        decide(
            thread_id,
            ScopeValue::from(&self.access_scope),
            subagent_report::reader_thread,
            |owner| lookup(&self.account_root, owner),
        )
        .into()
    }

    /// 这次调用生效的受限白名单；生效值是全局模式时为空。
    pub fn allowed_roots_for_thread(&self, thread_id: Option<&str>) -> &[PathBuf] {
        match self.access_scope_for_thread(thread_id) {
            AccessScope::Restricted => &self.allowed_paths,
            AccessScope::Full => &[],
        }
    }
}
