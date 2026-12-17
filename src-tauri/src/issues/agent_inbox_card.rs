//! 确认卡（`task_action_confirm`，同事三线接口 v1 §3.3）题面上的预览：标题、来自谁、截止时间，**原文**。
//!
//! 只在出卡前校验（`inbox_item` / `review_item`）时随回包给 sidecar，由 sidecar 填进卡片题面给本人看
//! （界面按纯文本显示）。sidecar 不把它回给模型：模型看到的是包好不可信边界的 `item` / `issue`。

use super::agent_inbox_brief::{review_via, ReviewVia, ThreadTitles};
use super::model::IssueRecord;
use super::pending_item::PendingItem;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CardPreview {
    pub title: String,
    /// 等我接：派来的同事 / 外部来源名；等我验收：交回的同事名或负责对话的标题。
    pub from: String,
    pub due_at: Option<i64>,
}

/// 「等我接」条目的卡片预览。
pub fn of_pending(item: &PendingItem) -> CardPreview {
    CardPreview {
        title: item.title.clone(),
        from: item.from.display.clone(),
        due_at: item.due_at,
    }
}

/// 「等我验收」任务的卡片预览；`from` 跟 `review_via` 走（同事名 / 对话标题）。
pub fn of_review(issue: &IssueRecord, titles: &dyn ThreadTitles) -> CardPreview {
    let from = match review_via(issue) {
        Some(ReviewVia::Colleague) => issue
            .colleague
            .as_ref()
            .map(|info| info.assignee_display.clone())
            .unwrap_or_default(),
        _ => issue
            .assignee_thread_id
            .as_deref()
            .and_then(|thread| titles.title(thread))
            .unwrap_or_default(),
    };
    CardPreview {
        title: issue.title.clone(),
        from,
        due_at: issue.due_at,
    }
}
