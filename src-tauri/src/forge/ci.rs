//! CI 结果汇总：把各平台的运行状态归一成 `pending | success | failure | none`。
//!
//! 规则（与方案 §4.10.5 一致）：任一失败 → `failure`；否则任一排队 / 运行中 →
//! `pending`；否则有成功 → `success`；没有任何运行 → `none`。被跳过 / 中性的运行
//! 不影响结果。

use super::types::{ForgeCiState, ForgeCiStatus};

/// 单个运行（GitHub check run / commit status、GitLab pipeline）的归一状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunState {
    Pending,
    Success,
    Failure,
    /// 跳过 / 中性：不计入汇总。
    Neutral,
}

/// 单个运行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CiRun {
    pub name: String,
    pub state: RunState,
    pub web_url: Option<String>,
}

/// GitHub check run：`status` 未完成即运行中；完成后看 `conclusion`。
const CHECK_STATUS_COMPLETED: &str = "completed";
const CHECK_NEUTRAL_CONCLUSIONS: &[&str] = &["neutral", "skipped"];
const CHECK_SUCCESS_CONCLUSION: &str = "success";

pub fn github_check_state(status: &str, conclusion: Option<&str>) -> RunState {
    if status != CHECK_STATUS_COMPLETED {
        return RunState::Pending;
    }
    match conclusion {
        Some(CHECK_SUCCESS_CONCLUSION) => RunState::Success,
        Some(c) if CHECK_NEUTRAL_CONCLUSIONS.contains(&c) => RunState::Neutral,
        // failure / timed_out / cancelled / action_required / startup_failure / stale
        Some(_) => RunState::Failure,
        None => RunState::Pending,
    }
}

/// GitHub commit status：`success | pending | failure | error`。
const STATUS_SUCCESS: &str = "success";
const STATUS_PENDING: &str = "pending";

pub fn github_status_state(state: &str) -> RunState {
    match state {
        STATUS_SUCCESS => RunState::Success,
        STATUS_PENDING => RunState::Pending,
        _ => RunState::Failure,
    }
}

/// GitLab pipeline 状态。`manual` 等待人工触发，按运行中处理。
const GITLAB_SUCCESS: &str = "success";
const GITLAB_FAILURES: &[&str] = &["failed", "canceled"];
const GITLAB_SKIPPED: &str = "skipped";

pub fn gitlab_pipeline_state(status: &str) -> RunState {
    match status {
        GITLAB_SUCCESS => RunState::Success,
        GITLAB_SKIPPED => RunState::Neutral,
        s if GITLAB_FAILURES.contains(&s) => RunState::Failure,
        // created / waiting_for_resource / preparing / pending / running / scheduled / manual
        _ => RunState::Pending,
    }
}

/// 汇总多个运行。
pub fn summarize(runs: &[CiRun]) -> ForgeCiStatus {
    let failed: Vec<&CiRun> = runs
        .iter()
        .filter(|r| r.state == RunState::Failure)
        .collect();
    let pending = runs.iter().find(|r| r.state == RunState::Pending);
    let success = runs.iter().find(|r| r.state == RunState::Success);
    let (state, link_run) = if let Some(first) = failed.first() {
        (ForgeCiState::Failure, Some(*first))
    } else if let Some(run) = pending {
        (ForgeCiState::Pending, Some(run))
    } else if let Some(run) = success {
        (ForgeCiState::Success, Some(run))
    } else {
        (ForgeCiState::None, None)
    };
    ForgeCiStatus {
        state,
        web_url: link_run.and_then(|r| r.web_url.clone()),
        failed_runs: failed.iter().map(|r| r.name.clone()).collect(),
        supported: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(name: &str, state: RunState) -> CiRun {
        CiRun {
            name: name.into(),
            state,
            web_url: Some(format!("https://ci/{name}")),
        }
    }

    #[test]
    fn empty_is_none() {
        let s = summarize(&[]);
        assert_eq!(s.state, ForgeCiState::None);
        assert!(s.web_url.is_none());
        assert!(s.supported);
    }

    #[test]
    fn failure_wins_over_pending_and_links_failed_run() {
        let s = summarize(&[
            run("a", RunState::Success),
            run("b", RunState::Pending),
            run("c", RunState::Failure),
        ]);
        assert_eq!(s.state, ForgeCiState::Failure);
        assert_eq!(s.failed_runs, vec!["c".to_string()]);
        assert_eq!(s.web_url.as_deref(), Some("https://ci/c"));
    }

    #[test]
    fn pending_wins_over_success_and_neutral_is_ignored() {
        let s = summarize(&[run("a", RunState::Success), run("b", RunState::Pending)]);
        assert_eq!(s.state, ForgeCiState::Pending);
        let only_neutral = summarize(&[run("n", RunState::Neutral)]);
        assert_eq!(only_neutral.state, ForgeCiState::None);
        let ok = summarize(&[run("a", RunState::Success), run("n", RunState::Neutral)]);
        assert_eq!(ok.state, ForgeCiState::Success);
    }

    #[test]
    fn maps_platform_states() {
        assert_eq!(github_check_state("queued", None), RunState::Pending);
        assert_eq!(
            github_check_state("completed", Some("success")),
            RunState::Success
        );
        assert_eq!(
            github_check_state("completed", Some("skipped")),
            RunState::Neutral
        );
        assert_eq!(
            github_check_state("completed", Some("timed_out")),
            RunState::Failure
        );
        assert_eq!(github_status_state("error"), RunState::Failure);
        assert_eq!(github_status_state("pending"), RunState::Pending);
        assert_eq!(gitlab_pipeline_state("running"), RunState::Pending);
        assert_eq!(gitlab_pipeline_state("manual"), RunState::Pending);
        assert_eq!(gitlab_pipeline_state("canceled"), RunState::Failure);
        assert_eq!(gitlab_pipeline_state("skipped"), RunState::Neutral);
        assert_eq!(gitlab_pipeline_state("success"), RunState::Success);
    }
}
