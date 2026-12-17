//! 后台跟踪（宿主唯一一份，多窗口共享）：跟踪项存在 `cicd` 存储域，重启后自动接着跟踪。
//!
//! 有跟踪项时每 [`c::POLL_INTERVAL`] 轮询一次；没有时休眠到 [`wake`]。状态变化广播
//! `cicd_run_updated`，桌面通知由前端按去重键发出（多窗口只弹一次）。

use std::sync::LazyLock;

use tokio::sync::Notify;

use super::constants as c;
use super::platform::CicdApi;
use super::store::{CicdStore, TrackedRun};
use super::track_logic::{self, Verdict};
use super::types::{CicdRunUpdate, CicdTrackOrigin};
use crate::forge::oauth::refresh::api_fresh;
use crate::forge::store::AccountStore;
use crate::forge::types::{ForgePlatform, ForgeResult};
use crate::ipc::constants::events as ipc_events;

static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

/// 有新的跟踪项时唤醒 tracker。
pub fn wake() {
    WAKE.notify_one();
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// 新跟踪项（推送 / 手动 / Agent 触发后调用）。同一仓库同一提交的推送跟踪只保留一份。
pub struct TrackRequest {
    pub repo_root: String,
    pub platform: ForgePlatform,
    pub account_key: String,
    pub repo_path: String,
    pub commit: String,
    pub branch: Option<String>,
    pub origin: CicdTrackOrigin,
    pub thread_id: Option<String>,
    pub workflow_id: Option<String>,
    /// 已知的运行（GitLab 触发直接返回）。
    pub run: Option<super::types::CicdRun>,
}

pub fn track(store: &CicdStore, request: TrackRequest) -> ForgeResult<String> {
    let started_ms = now_ms();
    let key = format!(
        "{}:{}:{}:{started_ms}",
        request.repo_root,
        request.commit,
        request.workflow_id.as_deref().unwrap_or_default()
    );
    let mut entry = TrackedRun {
        key: key.clone(),
        repo_root: request.repo_root,
        platform: request.platform,
        account_key: request.account_key,
        repo_path: request.repo_path,
        commit: request.commit,
        branch: request.branch,
        origin: request.origin,
        thread_id: request.thread_id,
        workflow_id: request.workflow_id,
        since: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        started_ms,
        runs: Default::default(),
    };
    if let Some(run) = request.run {
        entry.runs.insert(run.id, run.state);
    }
    store.update_tracked(|runs| {
        if entry.origin == CicdTrackOrigin::Push {
            runs.retain(|r| {
                !(r.origin == CicdTrackOrigin::Push
                    && r.repo_root == entry.repo_root
                    && r.commit == entry.commit)
            });
        }
        runs.push(entry);
    })?;
    wake();
    Ok(key)
}

/// GitHub 匹配窗口起点：往前放宽时钟偏差。
fn since_with_skew(since: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(since)
        .map(|t| {
            (t - chrono::Duration::seconds(c::DISPATCH_CLOCK_SKEW_SECS))
                .to_utc()
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_else(|_| since.to_string())
}

async fn poll_entry(
    accounts: &AccountStore,
    entry: &mut TrackedRun,
    claimed: &[String],
) -> ForgeResult<Vec<CicdRunUpdate>> {
    let account = accounts.find(&entry.account_key)?;
    let api = CicdApi::new(
        api_fresh(accounts, &account).await?,
        entry.repo_path.clone(),
    )?;
    let mut runs = Vec::new();
    let dispatch_pending = entry.platform == ForgePlatform::Github
        && entry.workflow_id.is_some()
        && entry.runs.is_empty();
    if dispatch_pending {
        let workflow = entry.workflow_id.clone().unwrap_or_default();
        let branch = entry.branch.clone().unwrap_or_default();
        let since = since_with_skew(&entry.since);
        runs.extend(
            api.find_dispatched(&workflow, &branch, &since, claimed)
                .await?,
        );
    } else if entry.origin == CicdTrackOrigin::Push {
        runs = api.runs_for_commit(&entry.commit).await?;
    } else {
        for id in track_logic::open_run_ids(entry) {
            runs.push(api.run(&id).await?);
        }
    }
    Ok(track_logic::merge_runs(entry, runs))
}

/// 一轮：读跟踪项 → 逐个轮询 → 写回（按键合并，不覆盖并发新增的）→ 广播。返回是否还有跟踪项。
async fn tick() -> bool {
    let state = crate::host::app_state();
    if state.issue_account_scope_token().is_none() {
        return true;
    }
    let store = CicdStore::new(&state.user_root());
    let accounts = AccountStore::keyring(
        &state.user_root(),
        state.user_hash(),
        &state.keyring.service_name,
    );
    let Ok(mut entries) = store.tracked() else {
        return false;
    };
    if entries.is_empty() {
        return false;
    }
    let claimed = track_logic::claimed_ids(&entries);
    let mut updates = Vec::new();
    let mut finished = Vec::new();
    let now = now_ms();
    for entry in entries.iter_mut() {
        match poll_entry(&accounts, entry, &claimed).await {
            Ok(changes) => updates.extend(changes),
            Err(error) if !error.retryable => {
                tracing::warn!(target: c::LOG_TARGET, code = %error.code, "cicd tracking dropped");
                finished.push(entry.key.clone());
                continue;
            }
            Err(_) => {}
        }
        match track_logic::verdict(entry, now) {
            Verdict::Continue => {}
            Verdict::NotTriggered => {
                updates.push(track_logic::not_triggered(entry));
                finished.push(entry.key.clone());
            }
            Verdict::Finished | Verdict::Expired => finished.push(entry.key.clone()),
        }
    }
    let saved = store.update_tracked(|runs| {
        for run in runs.iter_mut() {
            if let Some(polled) = entries.iter().find(|e| e.key == run.key) {
                run.runs = polled.runs.clone();
            }
        }
        runs.retain(|r| !finished.contains(&r.key));
    });
    if saved.is_err() {
        tracing::warn!(target: c::LOG_TARGET, "cicd tracked runs not saved");
    }
    for update in updates {
        let _ = crate::host::emit(ipc_events::CICD_RUN_UPDATED, update);
    }
    entries.len() > finished.len()
}

/// `AppState` 注册后拉起（常驻后台任务，随进程退出）；`AppState` 与广播都经宿主接口，
/// 图形版与纯终端宿主共用。
pub fn start() {
    crate::runtime::spawn_background(async move {
        loop {
            let active = tick().await;
            if active {
                tokio::select! {
                    _ = tokio::time::sleep(c::POLL_INTERVAL) => {}
                    _ = WAKE.notified() => {}
                }
            } else {
                WAKE.notified().await;
            }
        }
    });
}
