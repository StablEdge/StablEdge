//! 看卡（[`prepare`]）与确认 / 取消（[`confirm`]）的编排。
//!
//! 确认的顺序：查登记（没有 / 已了结 / 执行中直接回）→ 置执行中 → 核对账号（换过就退回、不执行）
//! → 校验字段并做执行计划 → 派发卡与转发卡抢手机锁（手机在确认就退回）→ 执行 → 作答 → 了结、放锁。
//! 执行回拒（转发卡发不出去、收件人没解析出）时不作答：卡退回待确认、手机锁放回；另一条路已经了结的
//! 按已了结收。取消不核对账号、不执行，只作答取消标记。宿主能力经 [`Host`] 注入，单测换成假的。

use std::future::Future;
use std::sync::Mutex;

use serde_json::{json, Value};

use super::registry::{Card, CardKey, Cards};
use super::{answer_body, plan, view, Executed, Outcome, Plan, Refusal};
use crate::state::AccountScopeToken;

/// 本人的决定。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Decision {
    Confirm,
    Cancel,
}

/// 确认 / 取消成功：作答内容、sidecar 是否收下、转发记录有没有写回对话（只有转发卡有）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Reply {
    pub outcome: Outcome,
    pub accepted: bool,
    pub metadata_saved: Option<bool>,
}

/// 宿主能力：账号核对、手机锁、补全卡面、执行、作答。
pub(crate) trait Host: Sync {
    /// 卡到达时的账号现在还是不是当前账号。
    fn scope_current(&self, scope: &AccountScopeToken) -> bool;
    /// 抢手机锁；手机正在确认时返回 `false`。
    fn claim_phone(&self, question_id: &str) -> bool;
    /// 放手机锁：`resolved` 为真表示卡已了结。
    fn settle_phone(&self, question_id: &str, resolved: bool);
    /// 补全卡面（转发卡读对话、查同事目录；派发卡给只有名字的同事列目录匹配）；`edits` 同确认。
    fn enrich(
        &self,
        card: &Card,
        view: Value,
        edits: &Value,
    ) -> impl Future<Output = Result<Value, Refusal>> + Send;
    /// 执行。任务类卡的失败写进作答（`task_action_failed` / 逐人回执）；转发卡发不出去时回拒、不作答。
    fn execute(
        &self,
        key: &CardKey,
        plan: Plan,
        scope: AccountScopeToken,
    ) -> impl Future<Output = Result<Executed, Refusal>> + Send;
    /// 作答：`Ok(sidecar 是否收下)`，提交不出去回 `Err(原因)`。
    fn answer(
        &self,
        question_id: &str,
        body: String,
    ) -> impl Future<Output = Result<bool, String>> + Send;
}

fn guard(cards: &Mutex<Cards>) -> std::sync::MutexGuard<'_, Cards> {
    cards.lock().unwrap_or_else(|e| e.into_inner())
}

fn shown(
    cards: &Mutex<Cards>,
    question_id: &str,
    sub_id: Option<&str>,
) -> Result<(Card, Value), Refusal> {
    let found = guard(cards).find(question_id, sub_id);
    let (card, state) = found.ok_or(Refusal::NotFound)?;
    let marker = match &state {
        super::registry::CardState::Resolved { marker } => Some(marker.clone()),
        _ => None,
    };
    let shown = json!({
        "question_id": card.key.question_id,
        "sub_id": card.key.sub_id,
        "kind": card.kind.as_str(),
        "state": state.as_str(),
        "marker": marker,
        "card": view(card.kind, &card.question)?,
    });
    Ok((card, shown))
}

/// 看卡（只规整题面）：`{question_id, sub_id, kind, state, marker, card}`。
pub(crate) fn prepare(
    cards: &Mutex<Cards>,
    question_id: &str,
    sub_id: Option<&str>,
) -> Result<Value, Refusal> {
    shown(cards, question_id, sub_id).map(|(_, shown)| shown)
}

/// 看卡并由宿主补全 `card`（见 [`Host::enrich`]）。
pub(crate) async fn prepare_with<H: Host>(
    cards: &Mutex<Cards>,
    host: &H,
    question_id: &str,
    sub_id: Option<&str>,
    edits: &Value,
) -> Result<Value, Refusal> {
    let (card, mut shown) = shown(cards, question_id, sub_id)?;
    let base = shown["card"].take();
    shown["card"] = host.enrich(&card, base, edits).await?;
    Ok(shown)
}

/// 确认或取消一张卡；一张卡只执行一次。
pub(crate) async fn confirm<H: Host>(
    cards: &Mutex<Cards>,
    host: &H,
    question_id: &str,
    sub_id: Option<&str>,
    decision: Decision,
    edits: &Value,
) -> Result<Reply, Refusal> {
    let key = guard(cards)
        .find(question_id, sub_id)
        .map(|(card, _)| card.key)
        .ok_or(Refusal::NotFound)?;
    let card = guard(cards).begin(&key)?;
    let ready = match decision {
        Decision::Confirm => checked_plan(host, &card, edits).map(Some),
        Decision::Cancel => Ok(None),
    };
    let ready = match ready {
        Ok(ready) => ready,
        Err(refusal) => return Err(reopen(cards, &key, refusal)),
    };
    let locked = card.kind.uses_phone_lock();
    if locked && !host.claim_phone(&key.question_id) {
        return Err(reopen(cards, &key, Refusal::BusyPhone));
    }
    let executed = match ready {
        Some((plan, scope)) => match host.execute(&key, plan, scope).await {
            Ok(executed) => executed,
            Err(refusal) => return Err(refused(cards, host, &key, locked, refusal)),
        },
        None => Executed::plain(Outcome {
            marker: card.kind.cancelled_marker(),
            receipt: String::new(),
        }),
    };
    let Executed {
        outcome,
        metadata_saved,
    } = executed;
    let answered = host
        .answer(&key.question_id, answer_body(&key.sub_id, &outcome))
        .await;
    guard(cards).resolve(&key, outcome.marker);
    if locked {
        host.settle_phone(&key.question_id, true);
    }
    match answered {
        Ok(true) => Ok(Reply {
            outcome,
            accepted: true,
            metadata_saved,
        }),
        Ok(false) => Err(Refusal::AnswerLate {
            outcome,
            detail: String::new(),
        }),
        Err(detail) => Err(Refusal::AnswerLate { outcome, detail }),
    }
}

/// 账号没换过才做执行计划。
fn checked_plan<H: Host>(
    host: &H,
    card: &super::registry::Card,
    edits: &Value,
) -> Result<(Plan, AccountScopeToken), Refusal> {
    let scope = card
        .scope
        .clone()
        .filter(|scope| host.scope_current(scope))
        .ok_or(Refusal::ScopeChanged)?;
    let plan = plan(card.kind, &card.question, edits, &card.thread_id)?;
    Ok((plan, scope))
}

fn reopen(cards: &Mutex<Cards>, key: &CardKey, refusal: Refusal) -> Refusal {
    guard(cards).reopen(key);
    refusal
}

/// 执行回拒：别处已了结的按已了结收，其余退回待确认；手机锁放回（已了结时关卡）。
fn refused<H: Host>(
    cards: &Mutex<Cards>,
    host: &H,
    key: &CardKey,
    locked: bool,
    refusal: Refusal,
) -> Refusal {
    let done = match &refusal {
        Refusal::AlreadyResolved { marker } => {
            guard(cards).resolve(key, marker);
            true
        }
        _ => {
            guard(cards).reopen(key);
            false
        }
    };
    if locked {
        host.settle_phone(&key.question_id, done);
    }
    refusal
}
