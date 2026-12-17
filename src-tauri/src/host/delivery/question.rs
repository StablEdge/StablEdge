//! 问题表回答回传（照前端 `questionAnswerDeliverer.ts`）：认领送往这条对话的已答问题，以
//! `systemOrigin=question_answer` 发一轮（正文是用户的回答，`question_answers` 带问题原文与出处），
//! 起成后带本轮用户段 id 结算送达。
//!
//! 结算三种结局（同前端）：送达带段 id；对话忙是软释放（不带 error，不计次数）；其余没起成是
//! 真失败（带 `send_rejected`，宿主把尝试次数加一，到上限后问题表显示「回传失败」）。

use serde_json::json;

use super::claimer::Lease;
use super::sources::{described, now_ms, on_user_db, on_user_db_guarded};
use super::turn::{begin, Begun, Flow};
use crate::commands::agent::request::SystemOrigin;
use crate::thread_question::constants::{
    QUESTION_DELIVERY_MAX_ATTEMPTS, SOURCE_KIND_AGENT_CONFIRM,
};
use crate::thread_question::service;
use crate::thread_question::types::{QuestionAnswerRef, ThreadQuestion};
use crate::tui_bridge::{DeliverySource, DeliverySpec};

const ORIGIN_QUESTION_ANSWER: &str = "question_answer";
/// 前端 `QUESTION_SETTLE_ERROR.SEND_REJECTED`。
const SETTLE_SEND_REJECTED: &str = "send_rejected";
/// 编号前缀与各段分隔（同前端 `question/constants.ts`）。
const QUESTION_NO_PREFIX: &str = "Q-";
const ANSWER_LINE_SEPARATOR: &str = "：";
const ANSWER_BLOCK_SEPARATOR: &str = "\n\n";
const ANSWER_OPTION_SEPARATOR: &str = "\n";
const REF_TEXT_SEPARATOR: &str = "\n";

/// 卡片只读镜像不进回传正文（前端 `isMirrorQuestion`）。
fn is_mirror(question: &ThreadQuestion) -> bool {
    question.card_kind.is_some() || question.source_kind == SOURCE_KIND_AGENT_CONFIRM
}

fn question_no(question: &ThreadQuestion) -> String {
    format!("{QUESTION_NO_PREFIX}{}", question.no)
}

/// 前端 `answerContent`：选项与补充文字各自去空白，非空的用换行连起来。
fn answer_content(question: &ThreadQuestion) -> String {
    [&question.answer_option, &question.answer_text]
        .into_iter()
        .filter_map(|part| part.as_deref().map(str::trim))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(ANSWER_OPTION_SEPARATOR)
}

/// 前端 `composeAnswerBody`。
fn answer_body(questions: &[ThreadQuestion]) -> String {
    questions
        .iter()
        .map(|q| {
            format!(
                "{}{ANSWER_LINE_SEPARATOR}{}",
                question_no(q),
                answer_content(q)
            )
        })
        .collect::<Vec<_>>()
        .join(ANSWER_BLOCK_SEPARATOR)
}

/// 前端 `toAnswerRef`。
fn answer_ref(question: &ThreadQuestion) -> QuestionAnswerRef {
    QuestionAnswerRef {
        id: question.id.clone(),
        no: question_no(question),
        from: question.source_kind.clone(),
        source_thread_id: question.source_thread_id.clone(),
        source_turn_id: question.source_turn_id.clone(),
        turn_no: question.source_turn_no,
        text: format!("{}{REF_TEXT_SEPARATOR}{}", question.title, question.body),
    }
}

async fn settle(
    claim_id: String,
    delivered: bool,
    segment: Option<String>,
    error: Option<&'static str>,
) {
    let applied = on_user_db_guarded("thread_question_settle", move |conn| {
        service::settle(
            conn,
            &claim_id,
            delivered,
            segment.as_deref(),
            error,
            now_ms(),
        )
        .map_err(described!())
    })
    .await;
    if let Some(applied) = applied {
        service::notify(&applied.changed, &applied.inbox);
    }
}

/// 认领、起轮、结算。
pub(super) async fn deliver(lease: &Lease) -> Flow {
    let thread = lease.thread_id().to_owned();
    let claim = on_user_db_guarded("thread_question_claim", move |conn| {
        service::claim(conn, &thread, now_ms()).map_err(described!())
    })
    .await
    .flatten();
    let Some(claim) = claim.filter(|claim| !claim.questions.is_empty()) else {
        return Flow::Nothing;
    };
    let questions: Vec<ThreadQuestion> = claim
        .questions
        .into_iter()
        .filter(|q| !is_mirror(q))
        .collect();
    if questions.is_empty() {
        settle(claim.claim_id, false, None, None).await;
        lease.cool_down();
        return Flow::Nothing;
    }
    let refs: Vec<QuestionAnswerRef> = questions.iter().map(answer_ref).collect();
    let body = answer_body(&questions);
    let metadata = json!({ "systemOrigin": ORIGIN_QUESTION_ANSWER, "questionAnswers": refs });
    let spec = DeliverySpec {
        thread_id: lease.thread_id().to_owned(),
        source: DeliverySource::Question,
        run_id: None,
        text: body.clone(),
        display: body,
        metadata: Some(metadata),
        configure: Box::new(move |request| {
            request.system_origin = Some(SystemOrigin::QuestionAnswer);
            request.question_answers = Some(refs);
        }),
    };
    let begun = begin(lease, spec).await;
    let (delivered, error) = match &begun {
        Begun::Started(_) => (true, None),
        Begun::Busy => (false, None),
        Begun::Failed(_) => (false, Some(SETTLE_SEND_REJECTED)),
    };
    settle(claim.claim_id, delivered, begun.segment_id(), error).await;
    begun.into_flow()
}

/// 补查用：有已答、还能回传的问题的对话。
pub(super) async fn pending_threads() -> Vec<String> {
    on_user_db("thread_question_answered_threads", |conn| {
        crate::storage::db::thread_question::answered_threads(conn, QUESTION_DELIVERY_MAX_ATTEMPTS)
            .map_err(|error| error.to_string())
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
#[path = "question_tests.rs"]
mod tests;
