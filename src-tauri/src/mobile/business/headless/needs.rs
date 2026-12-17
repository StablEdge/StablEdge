//! `need.resolve`（bridgeResolve.ts、bridgeAnswer.ts、bridgeDecline.ts）：审批与提问走终端
//! `turn.approve` / `turn.answer` 同一个宿主入口（`host_api`）。卡片是 [`super::live_hitl`] 合成的
//! 那几张；处理后按卡片状态判断是否成功，成功才记「由手机处理」（`need.closed` 标 `by: "phone"`）。
//!
//! 整个处理过程持有业务层的锁：同一项的重复请求排在后面，轮到时卡已不在待处理，回已处理；推送循环
//! 也要等处理完，不会在两步之间推出没标 `by` 的 `need.closed`。
use serde_json::{json, Map, Value};

use super::super::view;
use super::ack::{self, code, fail, ok, Ack};
use super::live;
use crate::mobile::colleague_confirm::{self, close_reason};
use crate::mobile::colleague_confirm_card::MobileColleagueClaim;
use crate::mobile::secret_input;
use crate::mobile::secret_input_card::MobileSecretClaim;
use crate::tui_bridge::host_api;

const NEED_APPROVAL: &str = "a:";
const NEED_QUESTION: &str = "q:";
const NEED_DECISION: &str = "d:";

/// 手机上不展开的提问卡（secretInputKinds.ts `MOBILE_HIDDEN_INPUT_KINDS`）。
const MOBILE_HIDDEN_INPUT_KINDS: &[&str] = &[
    "credential",
    "plugin_activation",
    "share_confirm",
    "secret_env",
    "secret_env_delete",
    "secret_env_token_grant",
    "secret_env_remote_grant",
    "task_action_confirm",
    "task_dispatch_confirm",
];
/// bridgeDecline.ts：拒绝时各类卡回的标记（与桌面卡片、sidecar 同名常量逐字一致）。
const DECLINE_MARKERS: &[(&str, &str)] = &[
    ("credential", "credential_declined"),
    ("secret_env", "secret_env_declined"),
    ("secret_env_delete", "secret_env_declined"),
    ("secret_env_token_grant", "secret_env_declined"),
    ("secret_env_remote_grant", "secret_env_declined"),
    ("plugin_activation", "plugin_declined"),
    ("share_confirm", "share_cancelled"),
    ("task_action_confirm", "task_action_cancelled"),
    ("task_dispatch_confirm", "task_dispatch_cancelled"),
];
const PHONE_DECLINE_TEXT: &str = "（用户正在用手机，在手机上拒绝回答这个问题。请不要等这一项的答案，按现有信息继续，或换一种不需要它的做法。）";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Approval,
    Question,
    Decision,
}

/// snapshot.ts `parseNeedId`。
fn parse_need_id(need_id: &str) -> Option<(Kind, &str)> {
    let kinds = [
        (NEED_APPROVAL, Kind::Approval),
        (NEED_QUESTION, Kind::Question),
        (NEED_DECISION, Kind::Decision),
    ];
    kinds.into_iter().find_map(|(prefix, kind)| {
        let raw = need_id.strip_prefix(prefix)?;
        (!raw.is_empty()).then_some((kind, raw))
    })
}

fn specs(metadata: &Map<String, Value>) -> Vec<&Value> {
    let raw = metadata.get("questions").and_then(Value::as_array);
    raw.into_iter()
        .flatten()
        .filter(|item| item.is_object())
        .collect()
}

/// 题号规则同 snapshot.ts `questionsOf`：没有 id 的按 `q{序号}`。
fn spec_id(spec: &Value, index: usize) -> String {
    let id = spec
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty());
    id.map_or_else(|| format!("q{}", index + 1), str::to_owned)
}

fn input_kind(spec: &Value) -> &str {
    spec.get("inputKind").and_then(Value::as_str).unwrap_or("")
}

/// 手机能直接回答：没有手机上不展开的题。
fn answerable(metadata: &Map<String, Value>) -> bool {
    !specs(metadata)
        .iter()
        .any(|spec| MOBILE_HIDDEN_INPUT_KINDS.contains(&input_kind(spec)))
}

/// bridgeAnswer.ts `answerPayload`：每题都要有选项或自由文字，否则 `None`。
fn answer_payload(metadata: &Map<String, Value>, answer: Option<&Value>) -> Option<Value> {
    let mut list: Vec<(String, Vec<String>)> = specs(metadata)
        .iter()
        .enumerate()
        .map(|(index, spec)| {
            let options = spec
                .get("options")
                .and_then(Value::as_array)
                .into_iter()
                .flatten();
            let labels = options.filter_map(|o| o.get("label").and_then(Value::as_str));
            (spec_id(spec, index), labels.map(str::to_owned).collect())
        })
        .collect();
    if list.is_empty() {
        list.push(("q1".to_owned(), Vec::new()));
    }
    let by_id = |id: &str| -> Vec<String> {
        let value = match answer {
            Some(Value::String(text)) if id == list[0].0 => return vec![text.clone()],
            Some(Value::Object(map)) => map.get(id),
            _ => None,
        };
        match value {
            Some(Value::Array(items)) => items.iter().map(js_string).collect(),
            Some(Value::String(text)) => vec![text.clone()],
            _ => Vec::new(),
        }
    };
    let mut answers = Vec::new();
    for (id, options) in &list {
        let picked = by_id(id);
        let (selected, free): (Vec<String>, Vec<String>) =
            picked.into_iter().partition(|item| options.contains(item));
        let free_text = free.join("\n").trim().to_owned();
        if selected.is_empty() && free_text.is_empty() {
            return None;
        }
        answers.push(json!({ "question_id": id, "selected": selected, "free_text": free_text }));
    }
    Some(Value::Array(answers))
}

/// JS `String(value)`（数组里的非字符串项）。
fn js_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => "null".to_owned(),
        other => other.to_string(),
    }
}

/// bridgeDecline.ts `declinePayload`。
fn decline_payload(metadata: &Map<String, Value>) -> Value {
    let one = |id: String, kind: &str| match DECLINE_MARKERS.iter().find(|(k, _)| *k == kind) {
        Some((_, marker)) => json!({ "question_id": id, "selected": [marker], "free_text": "" }),
        None => json!({ "question_id": id, "selected": [], "free_text": PHONE_DECLINE_TEXT }),
    };
    let mut answers: Vec<Value> = specs(metadata)
        .iter()
        .enumerate()
        .map(|(index, spec)| one(spec_id(spec, index), input_kind(spec)))
        .collect();
    if answers.is_empty() {
        answers.push(one("q1".to_owned(), ""));
    }
    Value::Array(answers)
}

/// 合成卡此刻的样子：是不是提问、还在不在等、metadata。
fn card(raw_id: &str) -> Option<(bool, bool, Map<String, Value>)> {
    let live = live::lock();
    let card = live.card(raw_id)?;
    Some((card.is_question(), card.pending(), card.metadata.clone()))
}

/// 密钥类 / 同事卡可能正在另一台手机上处理：拒绝也要先抢宿主锁（bridgePhoneCards.ts）。
/// 返回谁的锁；`Err` 表示另一台手机正在填。
fn claim(need_id: &str) -> Result<Option<Lock>, ()> {
    match colleague_confirm::claim(need_id) {
        MobileColleagueClaim::Claimed => return Ok(Some(Lock::Colleague)),
        MobileColleagueClaim::Phone => return Err(()),
        MobileColleagueClaim::NotArmed => {}
    }
    match secret_input::claim(need_id) {
        MobileSecretClaim::Claimed => Ok(Some(Lock::Secret)),
        MobileSecretClaim::Phone => Err(()),
        MobileSecretClaim::NotArmed => Ok(None),
    }
}

#[derive(Clone, Copy)]
enum Lock {
    Colleague,
    Secret,
}

fn settle(lock: Option<Lock>, need_id: &str, answered: bool) {
    let reason = if answered {
        close_reason::ANSWERED
    } else {
        close_reason::EXPIRED
    };
    let settled = match lock {
        Some(Lock::Colleague) => colleague_confirm::settle(need_id, Some(reason)),
        Some(Lock::Secret) => secret_input::settle(need_id, Some(reason)),
        None => Ok(()),
    };
    if settled.is_err() {
        tracing::warn!("mobile phone card close reason rejected");
    }
}

pub(super) async fn resolve(body: &Value) -> Ack {
    let need_id = ack::str_of(body, "need_id");
    let decision = ack::str_of(body, "decision");
    let Some((kind, raw_id)) = parse_need_id(need_id) else {
        return fail(code::BAD_REQUEST, "");
    };
    if kind == Kind::Decision {
        // 待确定项（`d:`）随推送一起接入；在那之前这里没有可答的项。
        if decision == "decline" {
            return fail(code::UNSUPPORTED, "decline is not supported here");
        }
        return fail(code::ALREADY_RESOLVED, "");
    }
    let mut core = super::core().await;
    let Some((question, pending, metadata)) = card(raw_id) else {
        return fail(code::NOT_FOUND, "");
    };
    if question != (kind == Kind::Question) {
        return fail(code::NOT_FOUND, "");
    }
    if !pending {
        return fail(code::ALREADY_RESOLVED, "");
    }
    let result = if question {
        answer(need_id, raw_id, decision, body, &metadata).await
    } else {
        approve(raw_id, decision, &metadata).await
    };
    match result {
        Ok(declined) => {
            view::mark_resolved_by_phone(&mut core.bridge, need_id);
            if declined {
                view::mark_declined_by_phone(&mut core.bridge, need_id);
            }
            core.dirty = true;
            super::kick();
            ok()
        }
        Err(fail) => {
            core.dirty = true;
            super::kick();
            Err(fail)
        }
    }
}

/// 审批：处理后卡片是已允许 / 已拒绝才算成功，否则 sidecar 已不在等（过期）。
async fn approve(
    raw_id: &str,
    decision: &str,
    metadata: &Map<String, Value>,
) -> Result<bool, ack::Fail> {
    if decision != "allow" && decision != "reject" {
        return Err(ack::Fail::new(code::BAD_REQUEST, ""));
    }
    let tool = metadata.get("toolName").and_then(Value::as_str);
    let sent = host_api::approve(raw_id, decision == "allow", tool, "once").await;
    if let Err(refusal) = &sent {
        tracing::info!(code = %refusal.code, "mobile approval was not delivered");
    }
    let status = card(raw_id).and_then(|(_, _, meta)| {
        meta.get("status")
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    match status.as_deref() {
        Some("approved" | "denied") => Ok(false),
        _ => Err(ack::Fail::new(code::EXPIRED, "")),
    }
}

/// 提问：回答或拒绝；返回是否是拒绝。
async fn answer(
    need_id: &str,
    raw_id: &str,
    decision: &str,
    body: &Value,
    metadata: &Map<String, Value>,
) -> Result<bool, ack::Fail> {
    let declining = decision == "decline";
    let answerable = answerable(metadata);
    if !declining && !answerable {
        return Err(ack::Fail::new(
            code::FORBIDDEN,
            "answer this on the desktop",
        ));
    }
    if !declining && decision != "answer" {
        return Err(ack::Fail::new(code::BAD_REQUEST, ""));
    }
    let answers = if declining {
        decline_payload(metadata)
    } else {
        answer_payload(metadata, body.get("answer"))
            .ok_or_else(|| ack::Fail::new(code::BAD_REQUEST, "every question needs an answer"))?
    };
    let secret = declining && !answerable;
    let lock = if secret {
        claim(need_id).map_err(|()| ack::Fail::new(code::BUSY, "being filled in"))?
    } else {
        None
    };
    if let Err(refusal) = host_api::answer(raw_id, answers).await {
        tracing::info!(code = %refusal.code, "mobile answer was not delivered");
    }
    let answered = card(raw_id).is_some_and(|(_, _, meta)| {
        let answer = meta
            .get("answer")
            .and_then(Value::as_str)
            .is_some_and(|a| !a.is_empty());
        answer && meta.get("answerExpired") != Some(&Value::Bool(true))
    });
    if secret {
        settle(lock, need_id, answered);
    }
    if answered {
        Ok(declining)
    } else {
        Err(ack::Fail::new(code::EXPIRED, ""))
    }
}

#[cfg(test)]
#[path = "needs_tests.rs"]
mod tests;
