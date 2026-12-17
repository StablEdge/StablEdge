//! 「待接受」统一条目（同事三线接口 v1 §5）：把三条「变成待办」的路（同事派来的任务、待接入、
//! 我派出去被拒绝回到我手上的）映射成同一种条目。纯函数，不碰库与网络。
//!
//! 和前端 `src/features/issues/pending/pendingItem.ts::pendingItemsOf`（待办页的合并列表）同一规则，
//! 两边对照同一份金样 `src-tauri/tests/fixtures/issue_pending_item_cases.json`；改规则两边一起改。
//!
//! 自动接收只有一种：命中待接入规则、宿主已经建成任务的单（`decided_by = auto`），以
//! `auto_accepted` 列出、不算待处理。同事派来的任务没有自动接收，一律 `pending`；上级、派发白名单
//! 只影响接受之后的执行档位（`exec_cap_choice`），这里不碰。待接入单的转换在子模块 `intake_item`。

mod intake_item;

use super::intake::types::{IntakeItem, IntakeState};
use super::model::IssueRecord;
use super::service::declined_back;
use crate::collab_types::protocol::DEEPLINK_PREFIX;
use serde::{Deserialize, Serialize};

/// 条目 key：`<来源>:<原始 id>`。
pub const PENDING_KEY_SEPARATOR: &str = ":";
const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const AUTO_ACCEPTED_KEEP_DAYS: i64 = 7;
/// 自动接收的条目只留最近这么久，更早的去任务列表里看。与前端 `AUTO_ACCEPTED_WINDOW_MS` 同值。
pub const AUTO_ACCEPTED_WINDOW_MS: i64 = AUTO_ACCEPTED_KEEP_DAYS * DAY_MS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PendingSource {
    /// 同事派来的任务（收件箱里的派任务，还没接受）。
    ColleagueTask,
    /// 同事在回复里请我的 Agent 做事（待接入，带请求 id）。
    ColleagueRequest,
    /// 收到的转发点了「加入待办」（待接入，不带请求 id）。
    ColleagueShare,
    /// 其他外部来源的待接入。
    External,
    /// Agent 提议新建的待办。
    AgentProposal,
    /// 我派给同事、被拒绝后回到我手上的。
    DeclinedBack,
}

impl PendingSource {
    pub fn as_str(self) -> &'static str {
        match self {
            PendingSource::ColleagueTask => "colleague_task",
            PendingSource::ColleagueRequest => "colleague_request",
            PendingSource::ColleagueShare => "colleague_share",
            PendingSource::External => "external",
            PendingSource::AgentProposal => "agent_proposal",
            PendingSource::DeclinedBack => "declined_back",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PendingState {
    /// 等本人点「接受」或「拒绝」。排序在前。
    Pending,
    /// 命中待接入自动接收规则、宿主已建成任务：只展示，不用再点。
    AutoAccepted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PendingFromKind {
    Colleague,
    External,
    Agent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PendingAutoReason {
    IntakeRule,
}

/// 收件箱里还没接受的派任务（已去掉撤回的和不是待接受的），同前端 `PendingOffer`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOffer {
    pub share_uuid: String,
    pub title: String,
    pub assigner_uuid: String,
    pub assigner_name: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingItemRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intake_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share_uuid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingItemFrom {
    pub kind: PendingFromKind,
    /// 只有同事才给；外部来源的裸 id 不往外带。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uuid: Option<String>,
    pub display: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingItem {
    pub key: String,
    pub source: PendingSource,
    #[serde(rename = "ref")]
    pub reference: PendingItemRef,
    /// 同事或外部写的原文；给 Agent 时由调用方包不可信边界。
    pub title: String,
    pub from: PendingItemFrom,
    pub created_at: i64,
    pub due_at: Option<i64>,
    pub state: PendingState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_reason: Option<PendingAutoReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_id: Option<String>,
    /// observe 模式下宿主记的「自动模式下会接收」（接口 §5）：只有待处理的待接入单才可能为真，
    /// 为假不输出。只是提示，仍等本人决定。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub would_accept: bool,
}

pub fn pending_key(source: PendingSource, raw_id: &str) -> String {
    format!("{}{PENDING_KEY_SEPARATOR}{raw_id}", source.as_str())
}

fn non_empty(raw: &str) -> Option<String> {
    (!raw.is_empty()).then(|| raw.to_owned())
}

/// `uuid` 原样判空（待接入的 actor 由调用方先去空白，同前端）；显示名去空白。
fn colleague_from(uuid: &str, display: &str) -> PendingItemFrom {
    PendingItemFrom {
        kind: PendingFromKind::Colleague,
        uuid: non_empty(uuid),
        display: display.trim().to_owned(),
    }
}

fn from_offer(offer: &PendingOffer) -> PendingItem {
    PendingItem {
        key: pending_key(PendingSource::ColleagueTask, &offer.share_uuid),
        source: PendingSource::ColleagueTask,
        reference: PendingItemRef {
            share_uuid: Some(offer.share_uuid.clone()),
            ..Default::default()
        },
        title: offer.title.clone(),
        from: colleague_from(&offer.assigner_uuid, &offer.assigner_name),
        created_at: offer.created_at,
        // 截止时间在任务正文里，收件箱列表项不带。
        due_at: None,
        state: PendingState::Pending,
        auto_reason: None,
        issue_id: None,
        would_accept: false,
    }
}

/// 被拒绝回到我手上的：发起人写拒绝的那位同事，时间取拒绝的时间。
fn from_declined(issue: &IssueRecord) -> PendingItem {
    let info = issue.colleague.as_ref();
    PendingItem {
        key: pending_key(PendingSource::DeclinedBack, &issue.id),
        source: PendingSource::DeclinedBack,
        reference: PendingItemRef {
            issue_id: Some(issue.id.clone()),
            ..Default::default()
        },
        title: issue.title.clone(),
        from: colleague_from(
            info.map_or("", |info| info.assignee_user_uuid.as_str()),
            info.map_or("", |info| info.assignee_display.as_str()),
        ),
        created_at: info.map_or(issue.updated_at, |info| info.status_at),
        due_at: issue.due_at,
        state: PendingState::Pending,
        auto_reason: None,
        issue_id: None,
        would_accept: false,
    }
}

/// 去掉已经有一条待处理的待接入代表的派任务（老数据里先点过「加入待办」）。
fn visible_offers<'a>(offers: &'a [PendingOffer], intake: &[IntakeItem]) -> Vec<&'a PendingOffer> {
    let covered: Vec<&str> = intake
        .iter()
        .filter(|item| item.state == IntakeState::Pending)
        .map(|item| item.link.as_str())
        .collect();
    offers
        .iter()
        .filter(|offer| {
            !covered.contains(&format!("{DEEPLINK_PREFIX}{}", offer.share_uuid).as_str())
        })
        .collect()
}

/// 全部「待接受」条目：待处理的在前；同一状态里等得久的在前；时间相同按 key 的码位顺序。
pub fn items_of(
    offers: &[PendingOffer],
    intake: &[IntakeItem],
    issues: &[IssueRecord],
    now: i64,
) -> Vec<PendingItem> {
    let mut items: Vec<PendingItem> = visible_offers(offers, intake)
        .into_iter()
        .map(from_offer)
        .chain(
            intake
                .iter()
                .filter_map(|item| intake_item::from_intake(item, now)),
        )
        .chain(
            issues
                .iter()
                .filter(|issue| declined_back(issue))
                .map(from_declined),
        )
        .collect();
    items.sort_by(|a, b| {
        a.state
            .cmp(&b.state)
            .then(a.created_at.cmp(&b.created_at))
            .then_with(|| a.key.cmp(&b.key))
    });
    items
}
