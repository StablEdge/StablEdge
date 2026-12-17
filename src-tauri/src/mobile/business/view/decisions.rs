//! 「待确定」表（question_ask 的非阻塞提问，宿主 thread_question 表）→ `d:` 待处理项：
//! bridgeDecisions.ts `decisionNeed` / `decisionNeeds`。每条伪装成一张单题提问卡（兼容旧版手机）；
//! ask_user 提问卡的镜像在卡还是活的 `q:` 项时不发，卡片只读镜像一律不发。
//!
//! 输入是宿主 `ThreadQuestionPendingItem` 的 JSON（`{question, master_title, source_thread_title}`），
//! B1 从 thread_question 表查出待答项原样传进 [`BridgeInput::decision_items`](super::BridgeInput)。

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{Map, Value};

use super::budget::{clip, js_trim, str_of};
use super::needs::{NeedRecord, NEED_DECISION, NEED_QUESTION};

/// 题干（标题 + 正文）整体上限（`DECISION_TEXT_LIMIT`）；clip 还要补一个省略号，所以按上限减一裁。
const DECISION_TEXT_LIMIT: usize = 1500;
const DECISION_TITLE_LIMIT: usize = 500;
const DECISION_OPTION_MAX: usize = 8;
const SOURCE_TITLE_LIMIT: usize = 80;
/// 伪装成单题提问卡时那一题的 id（`DECISION_QUESTION_ID`）。
const DECISION_QUESTION_ID: &str = "q1";
const KIND_QUESTION: &str = "question";
const STATUS_PENDING: &str = "pending";
/// platform/threadQuestionCommands.ts `THREAD_QUESTION_SOURCE_KIND`。
const SOURCE_AGENT_CARD: &str = "agent_card";
const SOURCE_AGENT_CONFIRM: &str = "agent_confirm";
const TITLE_BODY_SEPARATOR: &str = "\n\n";

#[derive(Debug, Serialize)]
struct DecisionQuestion {
    id: &'static str,
    question: String,
    options: Vec<Value>,
    allow_multiple: bool,
}

#[derive(Debug, Serialize)]
struct DecisionMeta {
    no: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_title: Option<String>,
}

/// bridgeDecisions.ts `decisionNeed` 的返回值；字段顺序与 TS 对象字面量一致。
#[derive(Debug, Serialize)]
struct DecisionNeed {
    id: String,
    kind: &'static str,
    conversation_id: String,
    conversation_title: String,
    created_at: Value,
    title: String,
    questions: Vec<DecisionQuestion>,
    options: Vec<Value>,
    answerable: bool,
    decision: DecisionMeta,
}

/// threadQuestionCommands.ts `isMirrorQuestion`：`card_kind` 非空，或来源是 agent_confirm。
fn is_mirror(question: &Map<String, Value>) -> bool {
    !str_of(question.get("card_kind")).is_empty()
        || str_of(question.get("source_kind")) == SOURCE_AGENT_CONFIRM
}

/// bridgeDecisions.ts `isOpenDecision`：还在等回答、且不是卡片只读镜像。
fn is_open(question: &Map<String, Value>) -> bool {
    str_of(question.get("status")) == STATUS_PENDING && !is_mirror(question)
}

/// bridgeDecisions.ts `decisionNeed`。
fn decision_need(item: &Value) -> Option<NeedRecord> {
    let question = item.get("question").and_then(Value::as_object)?;
    if !is_open(question) {
        return None;
    }
    let title = js_trim(str_of(question.get("title")));
    let body = js_trim(str_of(question.get("body")));
    let text = if body.is_empty() {
        title.to_owned()
    } else {
        format!("{title}{TITLE_BODY_SEPARATOR}{body}")
    };
    let options: Vec<Value> = question
        .get("options")
        .and_then(Value::as_array)
        .map(|options| options.iter().take(DECISION_OPTION_MAX).cloned().collect())
        .unwrap_or_default();
    let source = js_trim(str_of(item.get("source_thread_title")));
    let id = format!("{NEED_DECISION}{}", str_of(question.get("id")));
    let conversation_id = str_of(question.get("master_thread_id")).to_owned();
    let need = DecisionNeed {
        id: id.clone(),
        kind: KIND_QUESTION,
        conversation_id: conversation_id.clone(),
        conversation_title: str_of(item.get("master_title")).to_owned(),
        created_at: question
            .get("created_at_ms")
            .cloned()
            .unwrap_or(Value::Null),
        title: clip(title, DECISION_TITLE_LIMIT - 1),
        questions: vec![DecisionQuestion {
            id: DECISION_QUESTION_ID,
            question: clip(&text, DECISION_TEXT_LIMIT - 1),
            options: options.clone(),
            allow_multiple: false,
        }],
        options,
        answerable: true,
        decision: DecisionMeta {
            no: question.get("no").cloned().unwrap_or(Value::Null),
            source_title: (!source.is_empty()).then(|| clip(source, SOURCE_TITLE_LIMIT - 1)),
        },
    };
    Some(NeedRecord {
        id,
        conversation_id,
        expires_at: None,
        untimed: false,
        json: serde_json::to_value(&need).unwrap_or(Value::Null),
    })
}

/// bridgeDecisions.ts `decisionNeeds`：`live` 是这次已有的审批 / 提问 need id；agent_card 镜像对应的
/// `q:<卡片 id>` 还活着时跳过。
pub fn decision_needs(items: &[Value], live: &HashSet<&str>) -> Vec<NeedRecord> {
    items
        .iter()
        .filter(|item| {
            let question = item.get("question");
            let via_card = question
                .filter(|q| str_of(q.get("source_kind")) == SOURCE_AGENT_CARD)
                .map(|q| str_of(q.get("via_card_id")))
                .filter(|card| !card.is_empty());
            !via_card.is_some_and(|card| live.contains(format!("{NEED_QUESTION}{card}").as_str()))
        })
        .filter_map(decision_need)
        .collect()
}
