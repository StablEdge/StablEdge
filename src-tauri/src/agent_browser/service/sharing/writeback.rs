//! 回写编排：导出 agent 浏览器的 Cookie → 和注入快照比 → 重读用户侧此刻的值 → 只写 agent
//! 本轮真正改过的（规则见 [`snapshot`]）。没有快照、或重读用户侧失败时一律不写。
//!
//! 日志（target `stabledge::agent_browser`）只记条数、`name@domain` 与可注册域名，不记值。

use super::super::cookie_io::{blocking, write_embedded};
use super::super::{backend_of, SharedState};
use crate::agent_browser::cookies::{self, cdp, snapshot, source, CookieRecord, CookieSource};
use std::collections::BTreeSet;

const TARGET: &str = "stabledge::agent_browser";

#[cfg(test)]
type TestMap<T> = std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, T>>>;

/// 单测按 thread 预置「回写前重读用户侧」的结果（单测没有 AppHandle，读不到真浏览器）。
#[cfg(test)]
pub(super) static TEST_USER_SIDE: TestMap<Vec<CookieRecord>> =
    std::sync::LazyLock::new(Default::default);

/// 单测按 thread 记下最近一次回写计划（`name@domain=value` 与计数），用来断言「写了什么」。
#[cfg(test)]
pub(super) static TEST_PLANS: TestMap<(Vec<String>, snapshot::WriteBackStats)> =
    std::sync::LazyLock::new(Default::default);

/// 日志用的 `name@domain` 列表（去重排序，不含值）。
fn name_domains(records: &[CookieRecord]) -> Vec<String> {
    let set: BTreeSet<String> = records
        .iter()
        .map(|c| format!("{}@{}", c.name, c.domain))
        .collect();
    set.into_iter().collect()
}

/// 重读用户侧此刻覆盖 `hosts` 的 Cookie；读不到返回 `None`。
async fn read_user_side(
    thread_id: &str,
    src: CookieSource,
    hosts: Vec<String>,
) -> Option<Vec<CookieRecord>> {
    #[cfg(test)]
    {
        let preset = TEST_USER_SIDE.lock().unwrap().get(thread_id).cloned();
        if preset.is_some() {
            return preset;
        }
    }
    let _ = thread_id;
    blocking(move || {
        let outcome =
            source::read_with_fallback(src, |s| cookies::read_cookies_covering(s, &hosts));
        outcome.used.is_some().then_some(outcome.records)
    })
    .await
    .flatten()
}

/// 把 agent 浏览器里覆盖 `hosts` 的、本轮真正改过的 Cookie 写回用户内嵌浏览器，返回写入条数。
pub(super) async fn write_back_changed(
    state: &SharedState,
    thread_id: &str,
    hosts: Vec<String>,
) -> usize {
    let exported = match backend_of(state).await.get_cookies(thread_id).await {
        Ok(c) => cookies::filter_for_hosts(c, &hosts),
        Err(e) => {
            tracing::warn!(target: TARGET, thread = thread_id, error = %e, "export cookies from agent browser failed");
            return 0;
        }
    };
    if exported.is_empty() {
        return 0;
    }
    let Some(snap) = snapshot::get(thread_id) else {
        tracing::info!(target: TARGET, thread = thread_id, exported = exported.len(), "cookie write-back skipped: no import snapshot (login sharing off or read failed)");
        return 0;
    };
    let candidates = snapshot::against_snapshot(&snap.cookies, exported);
    let plan = if candidates.items.is_empty() {
        snapshot::WriteBackPlan {
            write: Vec::new(),
            stats: candidates.stats,
        }
    } else {
        let Some(user_now) = read_user_side(thread_id, snap.source.clone(), hosts).await else {
            let skipped = candidates.items.len();
            tracing::warn!(target: TARGET, thread = thread_id, skipped, profile = %snapshot::profile_name(&snap.source), "cookie write-back skipped: re-reading the user side failed");
            return 0;
        };
        snapshot::against_user(candidates, &user_now)
    };
    #[cfg(test)]
    {
        let planned = plan.write.iter();
        let planned = planned.map(|c| format!("{}@{}={}", c.name, c.domain, c.value));
        let entry = (planned.collect(), plan.stats.clone());
        TEST_PLANS
            .lock()
            .unwrap()
            .insert(thread_id.to_string(), entry);
    }
    let s = &plan.stats;
    let sites = cdp::site_domains(&plan.write);
    tracing::info!(target: TARGET, thread = thread_id, write = plan.write.len(), added = s.added, changed = s.changed, skipped_unchanged = s.unchanged, skipped_user_changed = s.user_changed, skipped_partitioned = s.partitioned, host_only = s.host_only, domain_cookies = s.domain, host_domain_twins = s.host_domain_twins, profile = %snapshot::profile_name(&snap.source), sites = ?sites, "cookie write-back planned");
    if plan.write.is_empty() {
        return 0;
    }
    // host-only 不带前导点交给 `CreateCookie`：WebView2 是否把它存成域 Cookie 没有文档定论，
    // 这里记下写入时的 domain 形式，下次回写重读时由 `host_domain_twins` 暴露重复。
    tracing::debug!(target: TARGET, thread = thread_id, cookies = ?name_domains(&plan.write), "cookie write-back entries (name@domain; host-only has no leading dot)");
    let written = write_embedded(state, thread_id, plan.write.clone()).await;
    if written > 0 {
        snapshot::note_written(thread_id, &plan.write);
    }
    written
}
