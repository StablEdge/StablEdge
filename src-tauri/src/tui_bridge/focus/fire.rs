//! 发一轮自动轮次：给这批变过的视觉目标各截一张图、取终端最近 60 行，拼正文，走和 `turn.send`
//! 同一条路（[`turn::prepare_turn`] → [`turn::run_turn`]），只多带上 focus head 与截图。
//!
//! 帧推给发起专注的连接，轮次也记在它名下：连接断开时和手动轮次一起被中止。

use std::sync::Arc;

use serde_json::{json, Value};

use super::body::{self, Trigger};
use super::gate::Batch;
#[cfg(feature = "focus-screen")]
use super::masks;
use super::registry::{self, now_ms};
use super::runner::{publish_status, thread_busy};
use super::self_pids::SelfExclusion;
use crate::commands::agent::constants::defaults::DEFAULT_CHAT_MODE;
#[cfg(feature = "focus-screen")]
use crate::commands::focus::snapshot_inner;
use crate::focus::capture::FocusTarget;
#[cfg(feature = "focus-screen")]
use crate::focus::region::with_extra_masks;
use crate::focus::region::FocusRegions;
use crate::focus::terminal_watch::{self, EXCERPT_DEFAULT_LINES};
use crate::security::redaction::redact_sensitive;
use crate::tui_bridge::connection::Connection;
use crate::tui_bridge::protocol::{codes, events};
use crate::tui_bridge::threads::notify_thread;
use crate::tui_bridge::{turn, update_policy, LOG_TARGET};

/// 截图附件的类型（`snapshot_inner` 存的是 JPEG）。
#[cfg(feature = "focus-screen")]
const IMAGE_MIME: &str = "image/jpeg";

/// 这一批要取的东西（在锁里抄出来，锁外慢慢取）。
struct Plan {
    conn: Arc<Connection>,
    self_exclusion: Arc<SelfExclusion>,
    /// （名字，目标，屏蔽设置）
    visuals: Vec<(String, FocusTarget, FocusRegions)>,
    /// （shell_id，名字，最近一次命中）
    terminals: Vec<(String, String, Option<Trigger>)>,
}

/// 一次发射的结果，决定怎么告诉闸门。
enum Outcome {
    Sent,
    /// 截图期间对话被别人占了：这批放回去。
    Requeue,
    /// 发不了（连接没了、强制更新、准备失败、什么都没取到）：这批丢掉。
    Dropped,
}

pub(super) async fn fire(thread_id: String, gen: u64, batch: Batch) {
    let outcome = run(&thread_id, gen, &batch).await;
    let now = now_ms();
    let (sent, requeue) = match outcome {
        Outcome::Sent => (true, None),
        Outcome::Requeue => (false, Some(batch)),
        Outcome::Dropped => (false, None),
    };
    registry::with_session_gen(&thread_id, gen, |s| s.gate.finish(now, sent, requeue));
    publish_status(&thread_id);
}

fn plan(thread_id: &str, gen: u64, batch: &Batch) -> Option<Plan> {
    registry::with_session_gen(thread_id, gen, |s| {
        let conn = s.owner.upgrade()?;
        let mut visuals = Vec::new();
        let mut terminals = Vec::new();
        for watch in s.watches.iter().filter(|w| w.is_live()) {
            if !batch.watch_ids.contains(&watch.watch_id) {
                continue;
            }
            match (&watch.target, &watch.shell_id) {
                (Some(target), _) => {
                    visuals.push((watch.label.clone(), target.clone(), watch.regions.clone()))
                }
                (None, Some(shell_id)) => terminals.push((
                    shell_id.clone(),
                    watch.label.clone(),
                    watch.last_trigger.clone(),
                )),
                (None, None) => {}
            }
        }
        Some(Plan {
            conn,
            self_exclusion: s.self_exclusion.clone(),
            visuals,
            terminals,
        })
    })
    .flatten()
}

/// 截一张图；盯显示器时现取终端版窗口的位置，遮掉它们。
#[cfg(feature = "focus-screen")]
async fn snapshot(
    thread_id: &str,
    target: FocusTarget,
    regions: FocusRegions,
    exclusion: &Arc<SelfExclusion>,
) -> Option<Value> {
    let regions = match target {
        FocusTarget::Display { index } if !exclusion.is_empty() => {
            let exclusion = exclusion.clone();
            let extra = tokio::task::spawn_blocking(move || {
                masks::current_display_masks(index, &exclusion)
            })
            .await
            .unwrap_or_default();
            with_extra_masks(&regions, &extra)
        }
        _ => regions,
    };
    match snapshot_inner(
        crate::host::app_state(),
        target,
        thread_id.to_owned(),
        regions,
    )
    .await
    {
        Ok(record) => Some(json!({
            "path": record.stored_path,
            "name": record.stored_name,
            "mime_type": IMAGE_MIME,
        })),
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "tui focus snapshot failed");
            None
        }
    }
}

/// 纯终端宿主（没开 `focus-screen`）不截图：视觉目标在核对时就被拒了，走不到这里。
#[cfg(not(feature = "focus-screen"))]
async fn snapshot(
    _thread_id: &str,
    _target: FocusTarget,
    _regions: FocusRegions,
    _exclusion: &Arc<SelfExclusion>,
) -> Option<Value> {
    None
}

async fn excerpt(shell_id: &str) -> String {
    match crate::host::app_state().terminal.read(shell_id).await {
        Ok(read) => redact_sensitive(terminal_watch::excerpt(&read.output, EXCERPT_DEFAULT_LINES)),
        Err(_) => String::new(),
    }
}

async fn run(thread_id: &str, gen: u64, batch: &Batch) -> Outcome {
    let Some(plan) = plan(thread_id, gen, batch) else {
        return Outcome::Dropped;
    };
    if let Err(error) = update_policy::guard_send() {
        tracing::info!(target: LOG_TARGET, code = %error.code, "tui focus turn skipped");
        return Outcome::Dropped;
    }
    let mut images = Vec::new();
    let mut image_labels = Vec::new();
    for (label, target, regions) in plan.visuals {
        if let Some(image) = snapshot(thread_id, target, regions, &plan.self_exclusion).await {
            images.push(image);
            image_labels.push(label);
        }
    }
    let mut sections: Vec<String> = body::changed_section(&image_labels).into_iter().collect();
    let mut shell_ids = Vec::new();
    for (shell_id, label, trigger) in &plan.terminals {
        let text = excerpt(shell_id).await;
        sections.push(body::terminal_section(label, trigger.as_ref(), &text));
        shell_ids.push(shell_id.clone());
    }
    if sections.is_empty() {
        return Outcome::Dropped;
    }
    // 截图、读终端要几百毫秒：这期间用户自己发了一句，就等它答完再说。
    if thread_busy(thread_id).await {
        return Outcome::Requeue;
    }
    let Some(head) = registry::with_session_gen(thread_id, gen, |s| s.focus_head()) else {
        return Outcome::Dropped;
    };
    // 自动轮次落库显示的就是发给模型的正文（inbound 为 None）。
    let text = body::compose(sections);
    let prepared = turn::prepare_turn(thread_id, &text, None, None, None, None).await;
    let mut prepared = match prepared {
        Ok(prepared) => prepared,
        // 查完忙闲到占位之间别的连接抢先发了一句：和上面一样放回去，等它答完。
        Err(error) if error.code == codes::TURN_BUSY => return Outcome::Requeue,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, code = %error.code, "tui focus turn not prepared");
            return Outcome::Dropped;
        }
    };
    clear_used_triggers(thread_id, gen, &plan.terminals);
    let request = &mut prepared.request;
    request.chat_mode = Some(DEFAULT_CHAT_MODE.to_owned());
    request.focus = Some(head);
    if !images.is_empty() {
        request.image_attachments = Some(images);
    }
    let stream_id = request.stream_id.clone();
    let conn = plan.conn;
    conn.push_event(
        events::FOCUS_TURN_STARTED,
        json!({
            "thread_id": thread_id,
            "turn_id": stream_id,
            "images": image_labels,
            "terminals": shell_ids,
        }),
    );
    conn.own_turn(&stream_id);
    notify_thread(thread_id, true);
    turn::run_turn(conn, prepared.request, prepared.before, prepared.slot).await;
    Outcome::Sent
}

/// 这一轮用过的命中清掉（期间又有新命中的留着，下一轮再写）。
fn clear_used_triggers(thread_id: &str, gen: u64, used: &[(String, String, Option<Trigger>)]) {
    registry::with_session_gen(thread_id, gen, |s| {
        for (shell_id, _, trigger) in used {
            let Some(trigger) = trigger else {
                continue;
            };
            let found = s
                .watches
                .iter_mut()
                .find(|w| w.shell_id.as_deref() == Some(shell_id.as_str()));
            if let Some(watch) = found {
                if watch.last_trigger.as_ref() == Some(trigger) {
                    watch.last_trigger = None;
                }
            }
        }
    });
}

#[cfg(test)]
#[path = "fire_tests.rs"]
mod tests;
