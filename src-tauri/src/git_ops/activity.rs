//! 运行占用（状态栏 §4.7.4）：某个根目录下现在有哪些对话 / 子代理在运行。
//!
//! 本模块只做纯判断：运行中的执行单元由命令层从 `AppState`（流登记表、作用域解析、
//! 工作树登记表）收集后传进来，这里按「执行根与目标根互相包含」判断谁会受影响。
//! 切换分支 / 拉取 / 恢复暂存 / 关闭工作树在入口调用 [`ensure_confirmed`]：未确认且有占用时
//! 返回 [`codes::WORKSPACE_ACTIVE`]，前端再查 `git_workspace_activity` 列出占用方并二次确认。
//!
//! 非沙箱的子代理（`direct` 可写、只读）由 sidecar 上报到 [`super::activity_registry`]（《子代理状态与组合方案》§2.4.7）。

use std::path::{Path, PathBuf};

use serde::Serialize;
use specta::Type;

use crate::git_status::error::GitStatusError;
use crate::git_status::member_scope::path_is_inside;

use super::codes;

/// 执行单元类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    /// 正在流式输出的对话。
    Conversation,
    /// 子代理（隔离工作树里的可写子代理等）。
    Subagent,
}

/// 一个运行中的执行单元及其执行根。
#[derive(Debug, Clone)]
pub struct RunningUnit {
    pub kind: ActivityKind,
    /// 对话 id；子代理为派出它的对话。
    pub thread_id: String,
    /// 子代理的作用域 id（`worktree-…`）或 sidecar 上报的 worker id；对话为 `None`。
    pub scope_id: Option<String>,
    pub exec_roots: Vec<PathBuf>,
}

/// 受影响的一个条目（对话标题、窗口名由前端按 `thread_id` 补齐）。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceActivityItem {
    pub kind: ActivityKind,
    pub thread_id: String,
    pub scope_id: Option<String>,
    /// 与目标根重叠的那个执行根。
    pub exec_root: String,
}

/// `git_workspace_activity` 响应。
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceActivityResponse {
    pub root: String,
    pub items: Vec<WorkspaceActivityItem>,
}

/// 两个目录是否互相包含（相等、或一个在另一个之下）。
fn overlaps(a: &Path, b: &Path) -> bool {
    path_is_inside(a, b) || path_is_inside(b, a)
}

/// `units` 中执行根与 `root` 重叠的条目。
pub fn touching(units: &[RunningUnit], root: &Path) -> Vec<WorkspaceActivityItem> {
    units
        .iter()
        .filter_map(|unit| {
            let hit = unit.exec_roots.iter().find(|r| overlaps(r, root))?;
            Some(WorkspaceActivityItem {
                kind: unit.kind,
                thread_id: unit.thread_id.clone(),
                scope_id: unit.scope_id.clone(),
                exec_root: hit.to_string_lossy().into_owned(),
            })
        })
        .collect()
}

/// 写入口的运行保护：调用方传入运行单元和用户是否已确认。
#[derive(Debug, Clone, Copy)]
pub struct Gate<'a> {
    pub units: &'a [RunningUnit],
    pub confirmed: bool,
}

#[cfg(test)]
impl Gate<'static> {
    /// 不做保护（测试用）。
    pub const fn open() -> Self {
        Self {
            units: &[],
            confirmed: true,
        }
    }
}

/// 未确认且 `root` 下有运行单元时拒绝。
pub fn ensure_confirmed(gate: Gate<'_>, root: &Path, action: &str) -> Result<(), GitStatusError> {
    if gate.confirmed {
        return Ok(());
    }
    let items = touching(gate.units, root);
    if items.is_empty() {
        return Ok(());
    }
    let conversations = items
        .iter()
        .filter(|i| i.kind == ActivityKind::Conversation)
        .count();
    let subagents = items.len() - conversations;
    Err(GitStatusError::new(
        codes::WORKSPACE_ACTIVE,
        format!(
            "{action}会影响正在这个目录里运行的 {conversations} 个对话、{subagents} 个子代理，需要确认"
        ),
    ))
}

/// 未确认且对话 `thread_id` 正在运行时拒绝（把对话移入 / 移出工作树会改变它的执行根）。
pub fn ensure_thread_idle(
    gate: Gate<'_>,
    thread_id: &str,
    action: &str,
) -> Result<(), GitStatusError> {
    let running = gate
        .units
        .iter()
        .any(|u| u.kind == ActivityKind::Conversation && u.thread_id == thread_id);
    if gate.confirmed || !running {
        return Ok(());
    }
    Err(GitStatusError::new(
        codes::WORKSPACE_ACTIVE,
        format!("这条对话正在运行，{action}后它会在另一个目录里继续，需要确认"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(kind: ActivityKind, thread: &str, root: &Path) -> RunningUnit {
        RunningUnit {
            kind,
            thread_id: thread.to_string(),
            scope_id: None,
            exec_roots: vec![root.to_path_buf()],
        }
    }

    #[test]
    fn units_in_parent_child_or_same_dir_count_others_do_not() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("repo");
        let sub = repo.join("sub");
        let other = dir.path().join("other");
        for d in [&sub, &other] {
            std::fs::create_dir_all(d).unwrap();
        }
        let units = vec![
            unit(ActivityKind::Conversation, "same", &repo),
            unit(ActivityKind::Conversation, "child", &sub),
            unit(ActivityKind::Subagent, "parent", dir.path()),
            unit(ActivityKind::Conversation, "elsewhere", &other),
        ];
        let hits: Vec<_> = touching(&units, &repo)
            .into_iter()
            .map(|i| i.thread_id)
            .collect();
        assert_eq!(hits, vec!["same", "child", "parent"]);
    }

    #[test]
    fn gate_blocks_until_confirmed() {
        let dir = tempfile::tempdir().unwrap();
        let units = vec![unit(ActivityKind::Conversation, "t1", dir.path())];
        let blocked = ensure_confirmed(
            Gate {
                units: &units,
                confirmed: false,
            },
            dir.path(),
            "切换分支",
        )
        .expect_err("active dir must be confirmed");
        assert_eq!(blocked.code, codes::WORKSPACE_ACTIVE);
        ensure_confirmed(
            Gate {
                units: &units,
                confirmed: true,
            },
            dir.path(),
            "切换分支",
        )
        .expect("confirmed passes");
        ensure_confirmed(
            Gate {
                units: &[],
                confirmed: false,
            },
            dir.path(),
            "切换分支",
        )
        .expect("idle passes");
    }
}
