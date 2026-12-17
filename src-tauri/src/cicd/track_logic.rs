//! tracker 的纯逻辑：合并平台返回的运行、判断跟踪项是否结束。与 IO 无关，便于单测。

use super::constants as c;
use super::store::TrackedRun;
use super::types::{CicdRun, CicdRunState, CicdRunUpdate};

/// 跟踪项的去留。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Continue,
    /// 所有运行都结束了。
    Finished,
    /// 等待窗口内平台没有创建运行（推送没有触发 CI）。
    NotTriggered,
    /// 超过最长跟踪时长。
    Expired,
}

fn update(
    entry: &TrackedRun,
    run: Option<CicdRun>,
    previous: Option<CicdRunState>,
) -> CicdRunUpdate {
    CicdRunUpdate {
        repo_root: entry.repo_root.clone(),
        origin: entry.origin,
        thread_id: entry.thread_id.clone(),
        run,
        commit: entry.commit.clone(),
        previous,
    }
}

/// 把最新的运行列表并入跟踪项，返回状态有变化（含新出现）的运行事件。
pub fn merge_runs(entry: &mut TrackedRun, runs: Vec<CicdRun>) -> Vec<CicdRunUpdate> {
    let mut out = Vec::new();
    for run in runs {
        let previous = entry.runs.get(&run.id).copied();
        if previous == Some(run.state) {
            continue;
        }
        entry.runs.insert(run.id.clone(), run.state);
        out.push(update(entry, Some(run), previous));
    }
    out
}

/// 「没有触发」事件（只发一次，随后删除跟踪项）。
pub fn not_triggered(entry: &TrackedRun) -> CicdRunUpdate {
    update(entry, None, None)
}

/// 未结束的运行 ID（需要继续单独查询）。
pub fn open_run_ids(entry: &TrackedRun) -> Vec<String> {
    entry
        .runs
        .iter()
        .filter(|(_, s)| !s.is_terminal())
        .map(|(id, _)| id.clone())
        .collect()
}

/// 推送触发的跟踪项要等满发现窗口（各 workflow 创建运行的时间可能不同）；
/// 手动触发的只关心匹配到的那一次。
pub fn verdict(entry: &TrackedRun, now_ms: i64) -> Verdict {
    let age_ms = now_ms.saturating_sub(entry.started_ms);
    let window_ms = i64::try_from(c::DISCOVER_WINDOW.as_millis()).unwrap_or(i64::MAX);
    let max_ms = i64::try_from(c::TRACK_MAX_AGE.as_millis()).unwrap_or(i64::MAX);
    if age_ms > max_ms {
        return Verdict::Expired;
    }
    if entry.runs.is_empty() {
        return if age_ms > window_ms {
            Verdict::NotTriggered
        } else {
            Verdict::Continue
        };
    }
    let all_done = entry.runs.values().all(|s| s.is_terminal());
    let waited = entry.workflow_id.is_some()
        || entry.origin != super::types::CicdTrackOrigin::Push
        || age_ms > window_ms;
    if all_done && waited {
        Verdict::Finished
    } else {
        Verdict::Continue
    }
}

/// 所有跟踪项已认领的运行 ID（GitHub 手动触发匹配时排除，避免串号）。
pub fn claimed_ids(entries: &[TrackedRun]) -> Vec<String> {
    entries
        .iter()
        .flat_map(|e| e.runs.keys().cloned())
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;
    use crate::cicd::types::CicdTrackOrigin;
    use crate::forge::types::ForgePlatform;

    fn entry(origin: CicdTrackOrigin) -> TrackedRun {
        TrackedRun {
            key: "k".into(),
            repo_root: "r".into(),
            platform: ForgePlatform::Github,
            account_key: "a".into(),
            repo_path: "o/r".into(),
            commit: "abc1234".into(),
            branch: None,
            origin,
            thread_id: None,
            workflow_id: None,
            since: String::new(),
            started_ms: 0,
            runs: BTreeMap::new(),
        }
    }

    fn run(id: &str, state: CicdRunState) -> CicdRun {
        CicdRun {
            id: id.into(),
            number: None,
            name: "ci".into(),
            config_path: None,
            branch: None,
            commit: "abc1234".into(),
            event: None,
            state,
            web_url: None,
            created_at: None,
            updated_at: None,
            attempt: None,
        }
    }

    #[test]
    fn merge_emits_only_changes() {
        let mut e = entry(CicdTrackOrigin::Push);
        let first = merge_runs(&mut e, vec![run("1", CicdRunState::Queued)]);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].previous, None);
        assert!(merge_runs(&mut e, vec![run("1", CicdRunState::Queued)]).is_empty());
        let next = merge_runs(&mut e, vec![run("1", CicdRunState::Failed)]);
        assert_eq!(next[0].previous, Some(CicdRunState::Queued));
        assert!(open_run_ids(&e).is_empty());
    }

    #[test]
    fn push_waits_for_window_then_finishes() {
        let window = i64::try_from(c::DISCOVER_WINDOW.as_millis()).expect("ms");
        let mut e = entry(CicdTrackOrigin::Push);
        assert_eq!(verdict(&e, 1), Verdict::Continue);
        assert_eq!(verdict(&e, window + 1), Verdict::NotTriggered);
        merge_runs(&mut e, vec![run("1", CicdRunState::Success)]);
        assert_eq!(verdict(&e, 1), Verdict::Continue);
        assert_eq!(verdict(&e, window + 1), Verdict::Finished);
    }

    #[test]
    fn manual_finishes_immediately_and_expires() {
        let mut e = entry(CicdTrackOrigin::Manual);
        merge_runs(&mut e, vec![run("9", CicdRunState::Canceled)]);
        assert_eq!(verdict(&e, 1), Verdict::Finished);
        let mut running = entry(CicdTrackOrigin::Agent);
        merge_runs(&mut running, vec![run("8", CicdRunState::Running)]);
        let max = i64::try_from(c::TRACK_MAX_AGE.as_millis()).expect("ms");
        assert_eq!(verdict(&running, max + 1), Verdict::Expired);
        assert_eq!(claimed_ids(&[e, running]), vec!["9", "8"]);
    }
}
