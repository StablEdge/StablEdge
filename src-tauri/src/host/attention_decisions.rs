//! 提醒事件源的「待确定」一支：待确定表（`thread_question` 的 pending）里新出现的问题 →
//! [`AttentionKind::DecisionPending`]。
//!
//! 口径同图形版前端 `bridgeDecisions.ts`：订 `thread_question_changed`，每次变化后重读跨对话待答汇总，
//! 第一次读只当基线（启动前就在的不推），之后新出现的可推问题各发一条：need id `d:<id>`、
//! 去重键 `decision:<id>`、归属主对话。卡片镜像（`card_kind` 非空或来源 `agent_confirm`）与
//! ask_user 提问卡镜像（来源 `agent_card`）不推，它们已经由流帧推过。
//! 由 [`super::attention::subscribe`] 第一次订阅时起，没人订就不起。
use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use super::attention::{self, AttentionEvent, AttentionKind, NEED_DECISION_PREFIX};
use super::events::HostRecvError;
use crate::thread_question::constants::{SOURCE_KIND_AGENT_CARD, SOURCE_KIND_AGENT_CONFIRM};
use crate::thread_question::types::ThreadQuestion;

const LOG_TARGET: &str = "stabledge::attention";
/// 问题状态：待回答（`ThreadQuestion.status`）。
const STATUS_PENDING: &str = "pending";
/// 一批变化（一次写多条）合并成一次重读。
const DEBOUNCE: Duration = Duration::from_millis(300);
const DEDUPE_PREFIX: &str = "decision:";

/// 起观察任务（进程内由 [`attention::subscribe`] 只调一次）。
pub(super) fn spawn() {
    let changes = super::subscribe(crate::ipc::constants::events::THREAD_QUESTION_CHANGED);
    crate::runtime::spawn_background(watch(changes));
}

async fn watch(mut changes: super::events::HostSubscription) {
    let mut known = Known::default();
    known.absorb(read_pending().await);
    loop {
        match changes.recv().await {
            Ok(_) => {}
            Err(HostRecvError::Lagged { skipped }) => {
                tracing::warn!(target: LOG_TARGET, skipped, "decision source lagged");
            }
            Err(HostRecvError::Closed) => break,
        }
        tokio::time::sleep(DEBOUNCE).await;
        // 防抖期间攒下的变化一起算这一次。
        while let Ok(Some(_)) = changes.try_recv() {}
        for event in known.absorb(read_pending().await) {
            attention::publish(event);
        }
    }
    tracing::info!(target: LOG_TARGET, "decision source stopped");
}

/// 读一次可推的待确定问题；宿主状态没装好或读库失败时 `None`（这一次不算数，下次再读）。
async fn read_pending() -> Option<Vec<ThreadQuestion>> {
    let read = crate::runtime::spawn_blocking(|| {
        let state = super::try_app_state()?;
        let conn = crate::storage::db::open_user_db(&state.user_root()).ok()?;
        let all = crate::thread_question::pending::pending_all(&conn).ok()?;
        Some(all.items.into_iter().map(|item| item.question).collect())
    });
    match read.await {
        Ok(questions) => questions,
        Err(error) => {
            tracing::warn!(target: LOG_TARGET, %error, "decision read task failed");
            None
        }
    }
}

/// 待回答、且不是卡片镜像（同 `bridgeDecisions.ts`）。
fn is_pushable(question: &ThreadQuestion) -> bool {
    question.status == STATUS_PENDING
        && question.card_kind.as_deref().is_none_or(str::is_empty)
        && question.source_kind != SOURCE_KIND_AGENT_CONFIRM
        && question.source_kind != SOURCE_KIND_AGENT_CARD
}

fn event_of(question: &ThreadQuestion) -> AttentionEvent {
    AttentionEvent {
        kind: AttentionKind::DecisionPending,
        thread_id: question.master_thread_id.clone(),
        stream_id: String::new(),
        need_id: Some(format!("{NEED_DECISION_PREFIX}{}", question.id)),
        title_hint: None,
        body_params: BTreeMap::new(),
        dedupe_key: format!("{DEDUPE_PREFIX}{}", question.id),
    }
}

/// 已见过的可推问题 id。第一次成功读到的一批只当基线。
#[derive(Default)]
struct Known {
    ids: Option<HashSet<String>>,
}

impl Known {
    /// 收下这一次读到的问题，返回新出现的可推问题的提醒；之后只记仍待回答的 id（不越攒越多）。
    fn absorb(&mut self, read: Option<Vec<ThreadQuestion>>) -> Vec<AttentionEvent> {
        let Some(questions) = read else {
            return Vec::new();
        };
        let pushable: Vec<&ThreadQuestion> = questions
            .iter()
            .filter(|question| is_pushable(question))
            .collect();
        let events = match &self.ids {
            None => Vec::new(),
            Some(seen) => pushable
                .iter()
                .filter(|question| !seen.contains(&question.id))
                .map(|question| event_of(question))
                .collect(),
        };
        self.ids = Some(
            pushable
                .iter()
                .map(|question| question.id.clone())
                .collect(),
        );
        events
    }
}

#[cfg(test)]
#[path = "attention_decisions_tests.rs"]
mod tests;
