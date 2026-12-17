//! 手动运行前的本地预检（§4.3）：全部由本地 git 状态与本地 CI 配置算出。

use super::localgit::LocalHead;
use super::types::{CicdPrecheck, CicdPrecheckKind, CicdPrecheckLevel, CicdRun, CicdWorkflow};

/// 预检输入（IO 由调用方完成）。
pub struct PreflightInput<'a> {
    pub head: &'a LocalHead,
    /// 运行目标分支（默认当前分支）。
    pub branch: &'a str,
    pub dirty_count: usize,
    pub workflow: Option<&'a CicdWorkflow>,
    /// 目标分支最近的运行（检查重复运行）。
    pub recent: &'a [CicdRun],
    pub can_write: bool,
}

fn check(kind: CicdPrecheckKind, level: CicdPrecheckLevel) -> CicdPrecheck {
    CicdPrecheck {
        kind,
        level,
        count: None,
        run_id: None,
    }
}

fn count(n: usize) -> Option<u32> {
    u32::try_from(n).ok()
}

pub fn evaluate(input: &PreflightInput<'_>) -> Vec<CicdPrecheck> {
    let mut out = Vec::new();
    if !input.can_write {
        out.push(check(CicdPrecheckKind::ReadOnly, CicdPrecheckLevel::Block));
    }
    let is_current = input.head.branch.as_deref() == Some(input.branch);
    if is_current && !input.head.published() {
        out.push(check(
            CicdPrecheckKind::BranchUnpublished,
            CicdPrecheckLevel::Block,
        ));
    }
    if is_current && input.head.tracking.ahead > 0 {
        out.push(CicdPrecheck {
            count: Some(input.head.tracking.ahead),
            ..check(CicdPrecheckKind::UnpushedCommits, CicdPrecheckLevel::Warn)
        });
    }
    if is_current && input.dirty_count > 0 {
        out.push(CicdPrecheck {
            count: count(input.dirty_count),
            ..check(CicdPrecheckKind::DirtyWorktree, CicdPrecheckLevel::Info)
        });
    }
    if let Some(workflow) = input.workflow {
        if workflow.locally_modified {
            out.push(check(
                CicdPrecheckKind::ConfigModified,
                CicdPrecheckLevel::Warn,
            ));
        }
        if workflow.costly {
            out.push(check(
                CicdPrecheckKind::CostlyRunner,
                CicdPrecheckLevel::Warn,
            ));
        }
        let running = input.recent.iter().find(|r| {
            !r.state.is_terminal()
                && r.branch.as_deref() == Some(input.branch)
                && r.config_path.as_deref() == Some(workflow.path.as_str())
        });
        if let Some(run) = running {
            out.push(CicdPrecheck {
                run_id: Some(run.id.clone()),
                ..check(CicdPrecheckKind::AlreadyRunning, CicdPrecheckLevel::Warn)
            });
        }
    }
    out
}

/// 有阻断项时不能运行；有警告项时需要用户（或 Agent 审批）确认。
pub fn blocked(checks: &[CicdPrecheck]) -> bool {
    checks.iter().any(|c| c.level == CicdPrecheckLevel::Block)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cicd::types::CicdRunState;

    fn head(ahead: u32, published: bool) -> LocalHead {
        let mut h = LocalHead {
            branch: Some("main".into()),
            commit: Some("abc1234".into()),
            ..LocalHead::default()
        };
        if published {
            h.tracking.upstream = Some("origin/main".into());
        }
        h.tracking.ahead = ahead;
        h
    }

    fn workflow(costly: bool, modified: bool) -> CicdWorkflow {
        CicdWorkflow {
            id: "build.yml".into(),
            name: "Build".into(),
            path: ".github/workflows/build.yml".into(),
            dispatchable: true,
            inputs: vec![],
            spec_inputs: false,
            costly,
            pinned: false,
            alias: None,
            locally_modified: modified,
            lint: vec![],
        }
    }

    fn kinds(checks: &[CicdPrecheck]) -> Vec<CicdPrecheckKind> {
        checks.iter().map(|c| c.kind).collect()
    }

    #[test]
    fn clean_state_has_no_checks() {
        let h = head(0, true);
        let wf = workflow(false, false);
        let checks = evaluate(&PreflightInput {
            head: &h,
            branch: "main",
            dirty_count: 0,
            workflow: Some(&wf),
            recent: &[],
            can_write: true,
        });
        assert!(checks.is_empty());
    }

    #[test]
    fn collects_all_local_signals() {
        let h = head(2, false);
        let wf = workflow(true, true);
        let running = CicdRun {
            id: "77".into(),
            number: None,
            name: "Build".into(),
            config_path: Some(wf.path.clone()),
            branch: Some("main".into()),
            commit: "abc1234".into(),
            event: None,
            state: CicdRunState::Running,
            web_url: None,
            created_at: None,
            updated_at: None,
            attempt: None,
        };
        let checks = evaluate(&PreflightInput {
            head: &h,
            branch: "main",
            dirty_count: 3,
            workflow: Some(&wf),
            recent: std::slice::from_ref(&running),
            can_write: false,
        });
        assert_eq!(
            kinds(&checks),
            vec![
                CicdPrecheckKind::ReadOnly,
                CicdPrecheckKind::BranchUnpublished,
                CicdPrecheckKind::UnpushedCommits,
                CicdPrecheckKind::DirtyWorktree,
                CicdPrecheckKind::ConfigModified,
                CicdPrecheckKind::CostlyRunner,
                CicdPrecheckKind::AlreadyRunning,
            ]
        );
        assert!(blocked(&checks));
        assert_eq!(checks[2].count, Some(2));
        assert_eq!(checks[6].run_id.as_deref(), Some("77"));
    }

    #[test]
    fn other_branch_skips_local_branch_checks() {
        let h = head(5, false);
        let checks = evaluate(&PreflightInput {
            head: &h,
            branch: "release",
            dirty_count: 4,
            workflow: None,
            recent: &[],
            can_write: true,
        });
        assert!(checks.is_empty());
    }
}
