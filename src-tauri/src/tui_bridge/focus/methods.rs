//! `focus.start` / `add` / `remove` / `update` / `stop` / `status`。
//!
//! 除 `stop`、`status` 外都回最新的 `FocusStatus`，同时广播一次 `focus_status`。

use std::sync::Arc;

use serde_json::Value;
use tokio::sync::mpsc;

use super::entry::WatchKind;
use super::keys;
use super::limits;
use super::params::{
    count_kinds, parse_client, parse_regions, parse_requirement, parse_targets, parse_watch_ids,
};
use super::registry::{self, now_ms, start_block, FocusSession};
use super::routing;
use super::runner::{self, publish_status, END_REQUESTED};
use super::self_pids;
use super::targets::{self, Resolved};
use crate::focus::watch::{self, WatchOwner};
use crate::tui_bridge::connection::Connection;
use crate::tui_bridge::protocol::{codes, BridgeError, BridgeResult};
use crate::tui_bridge::text::localized;
use crate::tui_bridge::threads::validate_thread_id;

fn thread_param(params: &Value) -> Result<String, BridgeError> {
    let raw = params
        .get("thread_id")
        .and_then(Value::as_str)
        .unwrap_or_default();
    validate_thread_id(raw).map(str::to_owned)
}

fn not_active() -> BridgeError {
    localized(codes::FOCUS_NOT_ACTIVE, keys::NOT_ACTIVE, &[])
}

fn watch_not_found() -> BridgeError {
    localized(codes::NOT_FOUND, keys::WATCH_NOT_FOUND, &[])
}

fn status_of(thread_id: &str) -> Value {
    let now = now_ms();
    registry::with_session(thread_id, |s| s.status_json(now))
        .unwrap_or_else(|| registry::inactive_status(thread_id))
}

/// 这条对话已在专注、或图形版正在盯：不能开始。
fn check_can_start(thread_id: &str) -> Result<(), BridgeError> {
    let gui_watching = watch::has_watch_not_owned_by(WatchOwner::Runner);
    match start_block(registry::is_active(thread_id), gui_watching) {
        Some(key) => Err(localized(codes::FOCUS_ACTIVE, key, &[])),
        None => Ok(()),
    }
}

pub(super) async fn start(conn: &Arc<Connection>, params: &Value) -> BridgeResult {
    let thread_id = thread_param(params)?;
    let requirement = parse_requirement(params)?;
    let specs = parse_targets(params)?;
    let (terminals, visual) = count_kinds(&specs);
    limits::check_counts(terminals, visual)?;
    if !crate::tui_bridge::account_gate::session_ready(crate::host::app_state()).await {
        return Err(localized(codes::NOT_READY, keys::NOT_LOGGED_IN, &[]));
    }
    check_can_start(&thread_id)?;
    let exclusion = Arc::new(self_pids::collect(parse_client(params)).await);
    let resolved = targets::resolve_all(specs, &exclusion).await?;
    // 核实目标要枚举窗口，这期间可能有人抢先开了：开盯前再查一次。
    check_can_start(&thread_id)?;
    routing::ensure_listeners();
    let (events, rx) = mpsc::unbounded_channel();
    let mut session = FocusSession::new(
        thread_id.clone(),
        Arc::downgrade(conn),
        requirement,
        now_ms(),
        exclusion.clone(),
        events,
    );
    for item in resolved {
        let watch_id = session.next_watch_id();
        let entry = targets::start_entry(watch_id, item, &exclusion);
        session.watches.push(entry);
    }
    let gen = session.gen;
    if let Err(session) = registry::insert(session) {
        targets::stop_host_watches(&session.host_ids());
        return Err(localized(codes::FOCUS_ACTIVE, keys::THREAD_ACTIVE, &[]));
    }
    runner::spawn_loop(thread_id.clone(), gen, rx);
    publish_status(&thread_id);
    Ok(status_of(&thread_id))
}

/// 这批目标里，哪些要新开、哪些替换已丢失的同名目标；已经在盯的同名目标跳过。纯函数。
pub(super) fn plan_add(
    existing: &[(String, bool)],
    resolved: Vec<Resolved>,
) -> Vec<(Option<usize>, Resolved)> {
    resolved
        .into_iter()
        .filter_map(
            |item| match existing.iter().position(|(key, _)| *key == item.key) {
                Some(index) if existing[index].1 => None,
                Some(index) => Some((Some(index), item)),
                None => Some((None, item)),
            },
        )
        .collect()
}

fn add_resolved(session: &mut FocusSession, resolved: Vec<Resolved>) -> Result<(), BridgeError> {
    let existing: Vec<(String, bool)> = session
        .watches
        .iter()
        .map(|w| (w.key.clone(), w.is_live()))
        .collect();
    let planned = plan_add(&existing, resolved);
    let (mut terminals, mut visual) = session.live_counts();
    for (_, item) in &planned {
        if item.kind == WatchKind::Terminal {
            terminals += 1;
        } else {
            visual += 1;
        }
    }
    limits::check_counts(terminals, visual)?;
    let exclusion = session.self_exclusion.clone();
    for (slot, item) in planned {
        match slot {
            Some(index) => {
                let stale = session.watches[index].host_watch_id.take();
                targets::stop_host_watches(&stale.into_iter().collect::<Vec<_>>());
                let watch_id = session.watches[index].watch_id.clone();
                session.watches[index] = targets::start_entry(watch_id, item, &exclusion);
            }
            None => {
                let watch_id = session.next_watch_id();
                let entry = targets::start_entry(watch_id, item, &exclusion);
                session.watches.push(entry);
            }
        }
    }
    Ok(())
}

pub(super) async fn add(params: &Value) -> BridgeResult {
    let thread_id = thread_param(params)?;
    let specs = parse_targets(params)?;
    let exclusion =
        registry::with_session(&thread_id, |s| s.self_exclusion.clone()).ok_or_else(not_active)?;
    let resolved = targets::resolve_all(specs, &exclusion).await?;
    registry::with_session(&thread_id, |s| add_resolved(s, resolved)).ok_or_else(not_active)??;
    publish_status(&thread_id);
    Ok(status_of(&thread_id))
}

pub(super) async fn remove(params: &Value) -> BridgeResult {
    let thread_id = thread_param(params)?;
    let ids = parse_watch_ids(params)?;
    let stopped = registry::with_session(&thread_id, |s| {
        if !ids
            .iter()
            .all(|id| s.watches.iter().any(|w| w.watch_id == *id))
        {
            return Err(watch_not_found());
        }
        let mut host_ids = Vec::new();
        s.watches.retain(|w| {
            let keep = !ids.contains(&w.watch_id);
            if !keep {
                host_ids.extend(w.host_watch_id.clone());
            }
            keep
        });
        Ok(host_ids)
    })
    .ok_or_else(not_active)??;
    targets::stop_host_watches(&stopped);
    publish_status(&thread_id);
    Ok(status_of(&thread_id))
}

/// 改一个视觉目标的屏蔽与裁切：还在盯的按新设置重开宿主盯梢（同一个 watch_id）。
pub(super) async fn update(params: &Value) -> BridgeResult {
    let thread_id = thread_param(params)?;
    let watch_id = params
        .get("watch_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| localized(codes::BAD_REQUEST, keys::BAD_WATCH_IDS, &[]))?
        .to_owned();
    let regions = parse_regions(params.get("regions"))?;
    registry::with_session(&thread_id, |s| {
        let exclusion = s.self_exclusion.clone();
        let watch = s.watch_mut(&watch_id).ok_or_else(watch_not_found)?;
        if watch.kind == WatchKind::Terminal {
            return Err(localized(
                codes::BAD_REQUEST,
                keys::TERMINAL_NO_REGIONS,
                &[],
            ));
        }
        watch.regions = regions;
        if watch.is_live() {
            let stale = watch.host_watch_id.take();
            targets::stop_host_watches(&stale.into_iter().collect::<Vec<_>>());
            watch.host_watch_id = targets::start_host_watch(
                watch.kind,
                watch.target.as_ref(),
                None,
                &watch.regions,
                &exclusion,
            );
        }
        Ok(())
    })
    .ok_or_else(not_active)??;
    publish_status(&thread_id);
    Ok(status_of(&thread_id))
}

/// 没在专注时回 `{stopped: false}`，不算错（客户端按一下 Esc 不该看到报错）。
pub(super) fn stop(params: &Value) -> BridgeResult {
    let thread_id = thread_param(params)?;
    Ok(serde_json::json!({ "stopped": runner::end(&thread_id, END_REQUESTED) }))
}

pub(super) fn status(params: &Value) -> BridgeResult {
    Ok(status_of(&thread_param(params)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::focus::region::FocusRegions;

    fn item(key: &str) -> Resolved {
        Resolved {
            key: key.into(),
            kind: WatchKind::Terminal,
            label: key.into(),
            target: None,
            shell_id: Some(key.into()),
            regions: FocusRegions::default(),
            saved_window: None,
        }
    }

    #[test]
    fn adding_skips_live_duplicates_and_replaces_lost_ones() {
        let existing = vec![
            ("terminal:a".to_owned(), true),
            ("terminal:b".to_owned(), false),
        ];
        let planned = plan_add(
            &existing,
            vec![item("terminal:a"), item("terminal:b"), item("terminal:c")],
        );
        let slots: Vec<(Option<usize>, String)> = planned
            .into_iter()
            .map(|(slot, item)| (slot, item.key))
            .collect();
        assert_eq!(
            slots,
            vec![
                (Some(1), "terminal:b".to_owned()),
                (None, "terminal:c".to_owned())
            ]
        );
    }
}
