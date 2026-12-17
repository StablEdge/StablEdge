//! 平台状态 → [`CicdRunState`]（映射表即常量）。

use super::types::CicdRunState;

const GH_COMPLETED: &str = "completed";
const GH_IN_PROGRESS: &str = "in_progress";
const GH_WAITING: &[&str] = &["waiting", "action_required"];
const GH_SUCCESS: &[&str] = &["success", "neutral"];
const GH_CANCELED: &str = "cancelled";
const GH_SKIPPED: &[&str] = &["skipped", "stale"];

/// GitHub run / job / step：`status` 未完成看进度；完成后看 `conclusion`。
pub fn github_state(status: &str, conclusion: Option<&str>) -> CicdRunState {
    if status != GH_COMPLETED {
        return if status == GH_IN_PROGRESS {
            CicdRunState::Running
        } else if GH_WAITING.contains(&status) {
            CicdRunState::Manual
        } else {
            // queued / requested / pending
            CicdRunState::Queued
        };
    }
    match conclusion {
        Some(c) if GH_SUCCESS.contains(&c) => CicdRunState::Success,
        Some(GH_CANCELED) => CicdRunState::Canceled,
        Some(c) if GH_SKIPPED.contains(&c) => CicdRunState::Skipped,
        Some(c) if GH_WAITING.contains(&c) => CicdRunState::Manual,
        // failure / timed_out / startup_failure
        Some(_) => CicdRunState::Failed,
        None => CicdRunState::Running,
    }
}

const GL_RUNNING: &[&str] = &["running", "canceling"];
const GL_MANUAL: &[&str] = &["manual", "scheduled"];
const GL_SUCCESS: &str = "success";
const GL_FAILED: &str = "failed";
const GL_CANCELED: &str = "canceled";
const GL_SKIPPED: &str = "skipped";

/// GitLab pipeline / job 状态。
pub fn gitlab_state(status: &str) -> CicdRunState {
    match status {
        GL_SUCCESS => CicdRunState::Success,
        GL_FAILED => CicdRunState::Failed,
        GL_CANCELED => CicdRunState::Canceled,
        GL_SKIPPED => CicdRunState::Skipped,
        s if GL_RUNNING.contains(&s) => CicdRunState::Running,
        s if GL_MANUAL.contains(&s) => CicdRunState::Manual,
        // created / waiting_for_resource / preparing / pending
        _ => CicdRunState::Queued,
    }
}

/// 多个运行的汇总状态（徽标用）：取严重度最高的。
pub fn worst<I: IntoIterator<Item = CicdRunState>>(states: I) -> Option<CicdRunState> {
    states.into_iter().max_by_key(|s| s.severity())
}

#[cfg(test)]
mod tests {
    use super::*;
    use CicdRunState as S;

    #[test]
    fn github_mapping() {
        assert_eq!(github_state("queued", None), S::Queued);
        assert_eq!(github_state("in_progress", None), S::Running);
        assert_eq!(github_state("waiting", None), S::Manual);
        assert_eq!(github_state("completed", Some("success")), S::Success);
        assert_eq!(github_state("completed", Some("neutral")), S::Success);
        assert_eq!(github_state("completed", Some("cancelled")), S::Canceled);
        assert_eq!(github_state("completed", Some("skipped")), S::Skipped);
        assert_eq!(github_state("completed", Some("timed_out")), S::Failed);
        assert_eq!(
            github_state("completed", Some("action_required")),
            S::Manual
        );
    }

    #[test]
    fn gitlab_mapping() {
        assert_eq!(gitlab_state("created"), S::Queued);
        assert_eq!(gitlab_state("running"), S::Running);
        assert_eq!(gitlab_state("manual"), S::Manual);
        assert_eq!(gitlab_state("success"), S::Success);
        assert_eq!(gitlab_state("failed"), S::Failed);
        assert_eq!(gitlab_state("canceled"), S::Canceled);
        assert_eq!(gitlab_state("skipped"), S::Skipped);
    }

    #[test]
    fn worst_prefers_failure_then_running() {
        assert_eq!(worst([S::Success, S::Failed, S::Running]), Some(S::Failed));
        assert_eq!(worst([S::Success, S::Queued]), Some(S::Queued));
        assert_eq!(worst([S::Skipped, S::Success]), Some(S::Success));
        assert_eq!(worst(Vec::new()), None);
        assert!(S::Failed.is_terminal());
        assert!(!S::Manual.is_terminal());
    }
}
