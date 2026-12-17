//! 投影输入的读缓存：推送循环每 200ms 一拍，库、sidecar、模型目录不必每拍都读。
//!
//! 对话列表 1 秒、项目 2 秒；对话尾部按 `(updated_at, msg_count)` 判新旧；模型 / 档位、Complex
//! 计划、产物按 `updated_at` 判新旧，另有 30 秒兜底（终端里换模型不一定改 `updated_at`）。
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::super::view::{CardTimeouts, HarnessInput, ProjectInput, SettingInput};
use super::folders::ThreadFolders;
use crate::commands::storage::ThreadInfo;
use crate::tui_bridge::host_api::{self, Catalog};

const LIST_TTL: Duration = Duration::from_secs(1);
const PROJECTS_TTL: Duration = Duration::from_secs(2);
const CATALOG_TTL: Duration = Duration::from_secs(10);
const STAMPED_TTL: Duration = Duration::from_secs(30);
const TIMEOUTS_TTL: Duration = Duration::from_secs(10);

struct Stamped<T> {
    stamp: i64,
    at: Instant,
    value: T,
}

impl<T: Clone> Stamped<T> {
    fn fresh(&self, stamp: i64) -> Option<T> {
        (self.stamp == stamp && self.at.elapsed() < STAMPED_TTL).then(|| self.value.clone())
    }
}

struct TailEntry {
    stamp: (i64, i64),
    limit: usize,
    segments: Vec<Value>,
}

#[derive(Default)]
pub(super) struct Caches {
    list: Option<(Instant, Vec<ThreadInfo>)>,
    tails: HashMap<String, TailEntry>,
    settings: HashMap<String, Stamped<SettingInput>>,
    harness: HashMap<String, Stamped<Option<HarnessInput>>>,
    artifacts: HashMap<String, Stamped<Option<Value>>>,
    projects: Option<(Instant, Vec<ProjectInput>)>,
    /// 与 `projects` 同一次读出的对话分组归属。
    thread_folders: ThreadFolders,
    catalog: Option<(Instant, Arc<Catalog>)>,
    pub(super) card_timeouts: CardTimeouts,
    timeouts_at: Option<Instant>,
}

fn expired(at: Option<Instant>, ttl: Duration) -> bool {
    at.is_none_or(|at| at.elapsed() >= ttl)
}

impl Caches {
    /// 这条对话（或全部）的缓存作废：手机改了它，下一拍按新的推。
    pub(super) fn invalidate(&mut self, thread_id: Option<&str>) {
        self.list = None;
        match thread_id {
            Some(id) => {
                self.settings.remove(id);
                self.harness.remove(id);
                self.artifacts.remove(id);
            }
            None => {
                self.settings.clear();
                self.harness.clear();
                self.artifacts.clear();
            }
        }
    }

    pub(super) fn invalidate_projects(&mut self) {
        self.projects = None;
    }

    /// 全部未归档对话，最近更新的在前。读失败时沿用上一次的。
    pub(super) async fn threads(&mut self) -> Vec<ThreadInfo> {
        if expired(self.list.as_ref().map(|(at, _)| *at), LIST_TTL) {
            let state = crate::host::app_state();
            match crate::commands::storage::tui_threads::list_recent(state).await {
                Ok(mut rows) => {
                    rows.retain(|row| row.archived_at.is_none());
                    let ids: std::collections::HashSet<&str> =
                        rows.iter().map(|row| row.id.as_str()).collect();
                    self.tails.retain(|id, _| ids.contains(id.as_str()));
                    self.list = Some((Instant::now(), rows));
                }
                Err(error) => tracing::warn!(code = %error.code, "mobile thread list failed"),
            }
        }
        self.list
            .as_ref()
            .map(|(_, rows)| rows.clone())
            .unwrap_or_default()
    }

    /// 对话最后 `limit` 段（读序）。
    pub(super) async fn tail(&mut self, info: &ThreadInfo, limit: usize) -> Vec<Value> {
        let stamp = (info.updated_at, info.msg_count);
        if let Some(entry) = self.tails.get(&info.id) {
            if entry.stamp == stamp && entry.limit >= limit {
                let skip = entry.segments.len().saturating_sub(limit);
                return entry.segments[skip..].to_vec();
            }
        }
        let state = crate::host::app_state();
        let tail = crate::commands::storage::tui_threads::load_tail(state, &info.id, limit).await;
        let segments = match tail {
            Ok(tail) => tail.segments,
            Err(error) => {
                tracing::warn!(code = %error.code, "mobile thread tail failed");
                return Vec::new();
            }
        };
        let entry = TailEntry {
            stamp,
            limit,
            segments: segments.clone(),
        };
        self.tails.insert(info.id.clone(), entry);
        segments
    }

    pub(super) async fn catalog(&mut self) -> Arc<Catalog> {
        if let Some((at, catalog)) = &self.catalog {
            if at.elapsed() < CATALOG_TTL && !catalog.keys.is_empty() {
                return catalog.clone();
            }
        }
        let catalog = Arc::new(host_api::model_catalog().await);
        self.catalog = Some((Instant::now(), catalog.clone()));
        catalog
    }

    /// 对话的模型 / 档位（显示文字）/ 手机模式名（snapshot.ts `ConversationSetting`）。
    pub(super) async fn setting(&mut self, info: &ThreadInfo, mode: &str) -> SettingInput {
        if let Some(mut value) = self
            .settings
            .get(&info.id)
            .and_then(|s| s.fresh(info.updated_at))
        {
            value.mode = mode.to_owned();
            return value;
        }
        let catalog = self.catalog().await;
        let (model, effort) = host_api::thread_model(&info.id)
            .await
            .unwrap_or((None, None));
        let mut setting = super::extras::setting_of(&catalog, model, effort);
        setting.mode = mode.to_owned();
        let stamped = Stamped {
            stamp: info.updated_at,
            at: Instant::now(),
            value: setting.clone(),
        };
        self.settings.insert(info.id.clone(), stamped);
        setting
    }

    /// 被打断、可续跑的 Complex 计划（resumable.ts `harnessPlanOf`）。只问 Complex 对话。
    pub(super) async fn harness(&mut self, info: &ThreadInfo) -> Option<HarnessInput> {
        if let Some(value) = self
            .harness
            .get(&info.id)
            .and_then(|s| s.fresh(info.updated_at))
        {
            return value;
        }
        let value = match host_api::harness_active(&info.id).await {
            Ok(snapshot) => snapshot.as_ref().and_then(super::extras::harness_of),
            Err(error) => {
                tracing::debug!(code = %error.code, "mobile harness lookup failed");
                None
            }
        };
        let stamped = Stamped {
            stamp: info.updated_at,
            at: Instant::now(),
            value: value.clone(),
        };
        self.harness.insert(info.id.clone(), stamped);
        value
    }

    /// 产物摘要（bridgeArtifacts.ts `artifactsSummary`）：只给打开过的对话算。
    pub(super) async fn artifacts(&mut self, info: &ThreadInfo) -> Option<Value> {
        if let Some(value) = self
            .artifacts
            .get(&info.id)
            .and_then(|s| s.fresh(info.updated_at))
        {
            return value;
        }
        let value = super::extras::artifact_rows(&info.id)
            .await
            .ok()
            .and_then(|rows| super::extras::artifacts_summary(&rows));
        let stamped = Stamped {
            stamp: info.updated_at,
            at: Instant::now(),
            value: value.clone(),
        };
        self.artifacts.insert(info.id.clone(), stamped);
        value
    }

    /// 全部项目（含已归档，投影自己滤）。读失败时沿用上一次的。
    pub(super) async fn projects(&mut self) -> Vec<ProjectInput> {
        if expired(self.projects.as_ref().map(|(at, _)| *at), PROJECTS_TTL) {
            match super::manage::load_projects().await {
                Ok((rows, thread_folders)) => {
                    self.projects = Some((Instant::now(), rows));
                    self.thread_folders = thread_folders;
                }
                Err(error) => tracing::warn!(%error, "mobile project list failed"),
            }
        }
        self.projects
            .as_ref()
            .map(|(_, rows)| rows.clone())
            .unwrap_or_default()
    }

    /// 对话的分组归属，随 [`Self::projects`] 一起读；先调它再调这个。
    pub(super) fn thread_folders(&self) -> &ThreadFolders {
        &self.thread_folders
    }

    /// 卡片限时设置：没读到过或过了 10 秒就重读（cardTimeoutStore `ensureLoaded`）。
    pub(super) async fn refresh_card_timeouts(&mut self, force: bool) {
        if !force && !expired(self.timeouts_at, TIMEOUTS_TTL) {
            return;
        }
        match super::extras::load_untimed().await {
            Ok(untimed) => {
                super::extras::sync_untimed(&mut self.card_timeouts, untimed);
                self.timeouts_at = Some(Instant::now());
            }
            Err(error) => tracing::debug!(%error, "mobile card timeout settings unavailable"),
        }
    }
}
