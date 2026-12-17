//! Agent 待办工具的「等我接」（同事三线接口 v1 §4.2，`/secure/issue/inbox`）：`list_inbox` 与
//! 出确认卡前的 `inbox_item` 校验。只读；接受 / 拒绝由本人在确认卡上点，前端调待办页同一套命令。
//!
//! - 条目规则见 [`super::pending_item`]（与待办页合并列表同一金样）；
//! - 同事派来、还没接受的任务由路由先从 UB 收件箱读好传进来（[`InboxOffer`]），读不到时只列本机条目，
//!   回包里 `degraded` 说明；
//! - 「接受后的执行方式」只读预览（[`ExecPreview`]）：同事派任务按派发关系与派发白名单现算，和接受后
//!   `exec_cap_choice` 的默认值同一个函数（[`default_from`]）；其他外部来源接受后默认不允许；Agent
//!   提议的不受执行封顶约束，不给预览。Agent 的参数改不了它；
//! - 给 Agent 的标题与来源名：除 Agent 提议外一律包不可信边界（[`super::untrusted`]）。

use super::assigner_relation::Relation;
use super::codes::{
    IssueError, IssueResult, ISSUE_ITEM_NOT_FOUND, ISSUE_ITEM_NOT_PENDING, ISSUE_ITEM_UNSUPPORTED,
};
use super::dispatch_allowlist::standing;
use super::exec_cap_choice::{default_from, ExecDefault, ExecDefaultReason};
use super::intake::types::IntakeItem;
use super::model::IssueRecord;
use super::pending_item::{items_of, PendingItem, PendingOffer, PendingSource, PendingState};
use super::untrusted::wrap_untrusted;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 出卡前校验时要做的动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemIntent {
    Accept,
    Decline,
}

/// 列表默认条数与上限（接口 §4.2 `limit`）。
pub const LIST_LIMIT_DEFAULT: u32 = 20;
pub const LIST_LIMIT_MAX: u32 = 50;
/// 截断时附在回包里的提示，`{n}` 是没列出的条数。
pub const MORE_NOTE_TEMPLATE: &str = "还有 {n} 条没列出，请本人去待办页查看。";
const MORE_NOTE_COUNT: &str = "{n}";

/// 读不到同事派来的任务时的降级说明（`degraded` 字段值）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const DEGRADED_COLLEAGUE_TASKS: &str = "colleague_tasks_unavailable";
/// 收件箱翻页到上限还没翻完：可能漏列更早的派任务。
#[cfg_attr(feature = "me", allow(dead_code))]
pub const DEGRADED_COLLEAGUE_TASKS_PARTIAL: &str = "colleague_tasks_partial";

/// 路由从 UB 收件箱读到的一条待接受派任务，带上列表项里 UB 实时算的派发关系。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxOffer {
    pub offer: PendingOffer,
    pub relation: Relation,
}

/// 接受后的执行方式（只读）。`silent`：运行命令和联网是否默认放行（不再逐条确认）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ExecPreview {
    pub silent: bool,
    pub reason: ExecDefaultReason,
}

impl From<ExecDefault> for ExecPreview {
    fn from(found: ExecDefault) -> Self {
        Self {
            silent: found.value.allows(),
            reason: found.reason,
        }
    }
}

/// 给 Agent 的一条「等我接」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentPendingItem {
    #[serde(flatten)]
    pub item: PendingItem,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exec_preview: Option<ExecPreview>,
}

/// 截断后的列表：`more` 是没列出的条数，`note` 有截断时才给。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limited<T> {
    pub items: Vec<T>,
    pub total: usize,
    pub more: usize,
    pub note: Option<String>,
}

/// `limit` 归一：不传取默认，0 按 1，超上限按上限。
pub fn clamp_limit(limit: Option<u32>) -> usize {
    let value = limit.unwrap_or(LIST_LIMIT_DEFAULT).clamp(1, LIST_LIMIT_MAX);
    usize::try_from(value).unwrap_or(usize::MAX)
}

pub fn limited<T>(mut all: Vec<T>, limit: Option<u32>) -> Limited<T> {
    let total = all.len();
    all.truncate(clamp_limit(limit));
    let more = total - all.len();
    Limited {
        items: all,
        total,
        more,
        note: (more > 0).then(|| MORE_NOTE_TEMPLATE.replace(MORE_NOTE_COUNT, &more.to_string())),
    }
}

fn preview(
    conn: &Connection,
    item: &PendingItem,
    relations: &HashMap<&str, Relation>,
    now: i64,
) -> Option<ExecPreview> {
    match item.source {
        PendingSource::AgentProposal | PendingSource::DeclinedBack => None,
        PendingSource::ColleagueTask => {
            let share = item.reference.share_uuid.as_deref().unwrap_or_default();
            let related = relations.get(share).copied().unwrap_or(Relation::Unknown);
            let assigner = item.from.uuid.as_deref().unwrap_or_default();
            Some(default_from(related, || standing(conn, assigner, now)).into())
        }
        // 待接入的外部单（含同事请求 / 转发）：接受时不勾「允许」就是不允许（`todoAccept.ts`）。
        _ => Some(ExecPreview {
            silent: false,
            reason: ExecDefaultReason::ExternalSource,
        }),
    }
}

/// 出口处理：Agent 提议之外的条目，标题与来源名都是别人写的，包不可信边界。
fn shield(mut item: PendingItem) -> PendingItem {
    if item.source != PendingSource::AgentProposal {
        item.title = wrap_untrusted(&item.title, true);
        item.from.display = wrap_untrusted(&item.from.display, true);
    }
    item
}

/// 全部「等我接」（未截断、未包边界）：待处理在前、等得久的在前，自动接收的近 7 天条目在后。
pub fn all_items(
    conn: &Connection,
    offers: &[InboxOffer],
    intake: &[IntakeItem],
    issues: &[IssueRecord],
    now: i64,
) -> Vec<AgentPendingItem> {
    let plain: Vec<PendingOffer> = offers.iter().map(|found| found.offer.clone()).collect();
    let relations: HashMap<&str, Relation> = offers
        .iter()
        .map(|found| (found.offer.share_uuid.as_str(), found.relation))
        .collect();
    items_of(&plain, intake, issues, now)
        .into_iter()
        .map(|item| AgentPendingItem {
            exec_preview: preview(conn, &item, &relations, now),
            item,
        })
        .collect()
}

/// `list_inbox`：截断到 `limit`，标题与来源名包不可信边界。
pub fn list_inbox(all: Vec<AgentPendingItem>, limit: Option<u32>) -> Limited<AgentPendingItem> {
    let mut found = limited(all, limit);
    found.items = found
        .items
        .into_iter()
        .map(|entry| AgentPendingItem {
            item: shield(entry.item),
            ..entry
        })
        .collect();
    found
}

/// `inbox_item`：出卡前校验 `item_key` 还在、还是待处理，返回包好边界的条目和执行方式预览。
/// 自动接收的回 `ISSUE_ITEM_NOT_PENDING`（`details.key` 是建成的任务 id），不出卡。被拒回到我手上的
/// 任务没有「拒绝」可言（只能改派、自己做或结束），`decline` 回 `ISSUE_ITEM_UNSUPPORTED`。
pub fn inbox_item(
    all: Vec<AgentPendingItem>,
    item_key: &str,
    intent: Option<ItemIntent>,
) -> IssueResult<AgentPendingItem> {
    let wanted = item_key.trim();
    let Some(found) = all.into_iter().find(|entry| entry.item.key == wanted) else {
        return Err(IssueError::new(
            ISSUE_ITEM_NOT_FOUND,
            "待接受里没有这一条，可能已处理或已撤回；请重新 list_inbox",
        ));
    };
    if found.item.state != PendingState::Pending {
        let error = IssueError::new(ISSUE_ITEM_NOT_PENDING, "这一条已经自动接收，不用再处理");
        return Err(match found.item.issue_id.clone() {
            Some(id) => error.with_key(id),
            None => error,
        });
    }
    if intent == Some(ItemIntent::Decline) && found.item.source == PendingSource::DeclinedBack {
        return Err(IssueError::new(
            ISSUE_ITEM_UNSUPPORTED,
            "被拒回来的任务不能「拒绝」；可以 accept 交给对话，或请本人去待办页改派、结束",
        ));
    }
    Ok(AgentPendingItem {
        item: shield(found.item),
        ..found
    })
}
