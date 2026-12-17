//! 调用方会话的归属链：自己 → 工作树作用域的父对话 → 子代理的父对话。
//!
//! 两种走法：
//! - [`owner_chain`]：宽松版，给 `/secure/issue` 判断「调用方是谁」，查不到就停在已知的那一级。
//! - [`owner_chain_strict`]：Gateway 拦越档动作用，fail-closed。会话查不到、父链断了、成环、
//!   层数超限或 `user.db` 查询失败都返回 [`ChainFault`]，调用方按默认档（只到本地提交）处理。

use super::codes::{
    ISSUE_GATE_CHAIN_INVALID, ISSUE_GATE_LOOKUP_FAILED, ISSUE_GATE_PARENT_MISSING,
    ISSUE_GATE_THREAD_UNKNOWN,
};
use super::constants::{SUBAGENT_PARENT_SQL, THREAD_EXISTS_SQL};
use rusqlite::{Connection, OptionalExtension};

/// 归属链最多走几层（自己 + 父对话 + 祖父对话 …），防止坏数据造成死循环。
pub const OWNER_CHAIN_MAX: usize = 4;

/// 查一级父对话的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Hop {
    /// 已知会话，没有父对话（链到头了）。
    Root,
    /// 已知会话，父对话是这个 id。
    Parent(String),
    /// 查不到这个会话（不在 `thread` 表、不是子代理、也不是登记中的工作树作用域）。
    Unknown,
}

/// 查找本身失败（库打不开、SQL 出错）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LookupFailed;

/// 严格归属链失败的原因，每种一个错误码。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChainFault {
    /// 请求带的 thread_id 查不到。
    ThreadUnknown,
    /// 父 id 有值，却查不到对应的会话（含工作树作用域登记已丢失）。
    ParentMissing,
    /// 归属链成环或超过 [`OWNER_CHAIN_MAX`] 层。
    ChainInvalid,
    /// `user.db` 打不开或查询出错。
    LookupFailed,
}

impl ChainFault {
    pub fn code(self) -> &'static str {
        match self {
            ChainFault::ThreadUnknown => ISSUE_GATE_THREAD_UNKNOWN,
            ChainFault::ParentMissing => ISSUE_GATE_PARENT_MISSING,
            ChainFault::ChainInvalid => ISSUE_GATE_CHAIN_INVALID,
            ChainFault::LookupFailed => ISSUE_GATE_LOOKUP_FAILED,
        }
    }

    pub fn describe(self) -> &'static str {
        match self {
            ChainFault::ThreadUnknown => "查不到发起这个动作的会话",
            ChainFault::ParentMissing => "会话的父对话查不到，归属链断了",
            ChainFault::ChainInvalid => "会话的归属链成环或层数过多",
            ChainFault::LookupFailed => "读取会话归属失败",
        }
    }
}

/// 父对话查找：工作树作用域用内存登记表，子代理 thread 用 `user.db` 的 `subagent_instance`。
pub trait ParentLookup {
    fn hop(&self, thread: &str) -> Result<Hop, LookupFailed>;
}

/// 生产实现。`user_db` 为 `None` 表示 `user.db` 打不开。
pub struct HostParents<'a> {
    pub user_db: Option<&'a Connection>,
}

impl ParentLookup for HostParents<'_> {
    fn hop(&self, thread: &str) -> Result<Hop, LookupFailed> {
        if thread.starts_with(crate::git_worktree::SCOPE_PREFIX) {
            return Ok(match crate::git_worktree::subagent_overlay(thread) {
                Some(overlay) if !overlay.parent_thread_id.trim().is_empty() => {
                    Hop::Parent(overlay.parent_thread_id.clone())
                }
                _ => Hop::Unknown,
            });
        }
        let conn = self.user_db.ok_or(LookupFailed)?;
        let parent: Option<String> = conn
            .query_row(SUBAGENT_PARENT_SQL, [thread], |row| row.get(0))
            .optional()
            .map_err(|_| LookupFailed)?;
        if let Some(parent) = parent.filter(|p| !p.trim().is_empty()) {
            return Ok(Hop::Parent(parent));
        }
        let known = conn
            .query_row(THREAD_EXISTS_SQL, [thread], |_| Ok(()))
            .optional()
            .map_err(|_| LookupFailed)?
            .is_some();
        Ok(if known { Hop::Root } else { Hop::Unknown })
    }
}

/// 宽松版归属链：自己在前，父对话在后；任何一级查不到就停。
pub fn owner_chain(thread: &str, parents: &dyn ParentLookup) -> Vec<String> {
    let mut chain = vec![thread.to_owned()];
    while chain.len() < OWNER_CHAIN_MAX {
        let Some(Ok(Hop::Parent(parent))) = chain.last().map(|last| parents.hop(last)) else {
            break;
        };
        if chain.contains(&parent) {
            break;
        }
        chain.push(parent);
    }
    chain
}

/// 严格版归属链：每一级都必须查得到，直到没有父对话的那一级。
pub fn owner_chain_strict(
    thread: &str,
    parents: &dyn ParentLookup,
) -> Result<Vec<String>, ChainFault> {
    let mut chain = vec![thread.to_owned()];
    loop {
        let current = chain.last().map(String::as_str).unwrap_or(thread);
        match parents.hop(current).map_err(|_| ChainFault::LookupFailed)? {
            Hop::Root => return Ok(chain),
            Hop::Unknown if chain.len() == 1 => return Err(ChainFault::ThreadUnknown),
            Hop::Unknown => return Err(ChainFault::ParentMissing),
            Hop::Parent(parent) => {
                if chain.contains(&parent) || chain.len() >= OWNER_CHAIN_MAX {
                    return Err(ChainFault::ChainInvalid);
                }
                chain.push(parent);
            }
        }
    }
}
