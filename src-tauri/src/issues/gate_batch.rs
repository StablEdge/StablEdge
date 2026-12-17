//! 工具列表的批量判定（Q-49 Q2-D）：sidecar 拼工具列表时一次问齐所有间接执行动作与执行封顶类别。
//!
//! 逐条问时每个动作都要各开一次任务库、各探一次读锁；这里只开一次库、只拿一次读锁，在同一个快照上
//! 同时算出封顶（[`super::exec_cap_derive::derive_on_checked`]）与「是否受任务约束」
//! （[`super::binding::constraint_on`]），每个动作的结论再由路由按逐条判定的同一套 `verdict` 得出。
//! 口径与逐条判定一致（`issues/tests/gate_batch_tests.rs` 逐项比对）：
//! - 本机没有任务库：两项都不约束；
//! - 读库失败（忙 / 读不了）：封顶返回 [`DeriveFault`]，受约束结论按查不清（没带 thread 时不约束，
//!   与 [`super::indirect_gate::guard`] 一致）；归属链先查不清时报归属链的原因码，与
//!   [`super::binding::constraint`] 先算链再开库的顺序一致。
//!
//! 封顶结论与逐条判定共用 [`super::exec_cap_cache`]：命中时只再查「是否受任务约束」（该项不缓存），
//! 未命中时在一个快照里两项一起算，并把查清了的封顶结论写回缓存。

use super::binding::{chain_of, constraint, constraint_on, no_issue_store, thread_of, Constraint};
use super::exec_cap_cache::{self, Lookup};
use super::exec_cap_derive::{derive_on_checked, DeriveFault, Derived};
use super::gate_read;
use super::owner::{HostParents, ParentLookup};
use std::path::Path;

/// 一个会话在同一个快照上的两项判定。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    /// 执行封顶；查不清时为 [`DeriveFault`]（守门按 `NoExec` 拒绝并带原因码）。
    pub cap: Result<Derived, DeriveFault>,
    /// 是否受任务约束（间接执行守门用）。
    pub indirect: Constraint,
}

impl Snapshot {
    fn free() -> Self {
        Self {
            cap: Ok(Derived::Free),
            indirect: Constraint::Free,
        }
    }
}

/// 生产入口：父对话查找用 `user.db`（打不开时按查找失败处理），只打开一次。
pub fn judge_blocking(user_root: &Path, thread: Option<&str>) -> Snapshot {
    let thread = thread_of(thread.map(str::to_owned));
    if no_issue_store(user_root) {
        return Snapshot::free();
    }
    // 每次执行类工具都要判：连接从池里借（Q-286），父对话查找只读。
    crate::storage::db::user_db_pool::with_optional_user_db(user_root, |user_db| {
        judge_with_parents(user_root, thread.as_deref(), &HostParents { user_db })
    })
}

fn judge_with_parents(user_root: &Path, thread: Option<&str>, parents: &HostParents) -> Snapshot {
    match exec_cap_cache::lookup(user_root, thread) {
        Lookup::Hit(derived) => Snapshot {
            cap: Ok(derived),
            indirect: thread.map_or(Constraint::Free, |t| constraint(user_root, t, parents)),
        },
        Lookup::Miss(generation) => {
            let found = judge(user_root, thread, parents);
            if let Ok(derived) = &found.cap {
                exec_cap_cache::store(user_root, thread, derived, generation);
            }
            found
        }
    }
}

/// 测试注入父对话查找。`thread` 须已归一化（[`thread_of`]）。
pub fn judge(user_root: &Path, thread: Option<&str>, parents: &dyn ParentLookup) -> Snapshot {
    if no_issue_store(user_root) {
        return Snapshot::free();
    }
    let read = gate_read::with_snapshot(user_root, |conn| Snapshot {
        cap: derive_on_checked(conn, thread, parents, super::store::now_ms()),
        indirect: thread.map_or(Constraint::Free, |t| constraint_on(conn, t, parents)),
    });
    read.unwrap_or_else(|fault| Snapshot {
        indirect: thread.map_or(Constraint::Free, |t| match chain_of(t, parents) {
            Err((code, why)) => Constraint::Unclear { code, why },
            Ok(_) => Constraint::Unclear {
                code: fault.code,
                why: fault.why.clone(),
            },
        }),
        cap: Err(fault.into()),
    })
}
