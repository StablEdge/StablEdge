//! 批量作答（方案 §7.2.2）：一个 IMMEDIATE 事务里逐条作答，每条一个 SAVEPOINT，部分成功。
//!
//! * 入参 1..=[`QUESTION_BATCH_MAX`] 条、id 不重复，否则整批 `QUESTION_BATCH_INVALID`，一条不写；
//! * 单条失败（冲突、镜像只读、不存在、回答不合规）只回滚这一条，记下错误码，继续下一条；
//! * 只有事务本身失败（BUSY、IO，即 `QUESTION_STORE_FAILED`）才整批失败；
//! * 暂缓规则：`agent_card` 且 `handoff` 才暂缓认领，普通问题永不暂缓；
//! * 提交后 `changed` 按主对话合并，`inbox` 取成功且未暂缓的回答目标，去重后每个目标对话只提醒一次，
//!   所以回传层第一次认领就拿到整批，合成一条回答消息。

use std::collections::BTreeSet;

use rusqlite::Connection;

// 本文件经 `#[path]` 挂成 `service::batch`：`super` 是 `service`，`super::super` 才是 `thread_question`。
use super::super::codes;
use super::super::constants::QUESTION_BATCH_MAX;
use super::super::types::{
    Applied, BatchAnswerItem, BatchAnswerItemResult, BatchAnswerResult, QuestionError,
    ThreadQuestion, ThreadQuestionChangedPayload,
};
use super::{answer_in, changed, immediate, AnswerInput, QuestionResult};

/// 批量作答的结果，外加需要在暂缓结束后补发提醒的问题（命令层逐个调 `after_answer`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BatchApplied {
    pub result: BatchAnswerResult,
    pub held: Vec<ThreadQuestion>,
}

fn invalid(message: impl Into<String>) -> QuestionError {
    QuestionError::new(codes::QUESTION_BATCH_INVALID, message)
}

fn validate(items: &[BatchAnswerItem]) -> QuestionResult<()> {
    if items.is_empty() || items.len() > QUESTION_BATCH_MAX {
        return Err(invalid(format!(
            "a batch holds 1 to {QUESTION_BATCH_MAX} answers, got {}",
            items.len()
        )));
    }
    let mut seen = BTreeSet::new();
    if let Some(item) = items.iter().find(|item| !seen.insert(item.id.as_str())) {
        return Err(invalid(format!("question {} appears twice", item.id)));
    }
    Ok(())
}

fn failed(id: &str, error: QuestionError) -> BatchAnswerItemResult {
    BatchAnswerItemResult {
        id: id.to_owned(),
        ok: false,
        question: None,
        code: Some(error.code.to_owned()),
        message: Some(error.message),
    }
}

/// 一次提交多条回答，见模块说明。
pub fn answer_batch(
    conn: &Connection,
    items: &[BatchAnswerItem],
    now_ms: i64,
) -> QuestionResult<Applied<BatchApplied>> {
    validate(items)?;
    let mut tx = immediate(conn)?;
    let mut results = Vec::with_capacity(items.len());
    let mut held = Vec::new();
    let mut by_master: Vec<(String, Vec<String>)> = Vec::new();
    let mut inbox = BTreeSet::new();
    for item in items {
        let input = AnswerInput {
            id: &item.id,
            answer_text: &item.answer_text,
            answer_option: item.answer_option.as_deref(),
            base_revision: item.base_revision,
            handoff: item.handoff,
        };
        let savepoint = tx.savepoint()?;
        match answer_in(&savepoint, input, now_ms) {
            Ok((question, was_held)) => {
                savepoint.commit()?;
                match by_master
                    .iter_mut()
                    .find(|(master, _)| *master == question.master_thread_id)
                {
                    Some((_, ids)) => ids.push(question.id.clone()),
                    None => by_master
                        .push((question.master_thread_id.clone(), vec![question.id.clone()])),
                }
                if was_held {
                    held.push(question.clone());
                } else {
                    inbox.insert(question.answer_to_thread_id.clone());
                }
                results.push(BatchAnswerItemResult {
                    id: item.id.clone(),
                    ok: true,
                    question: Some(question),
                    code: None,
                    message: None,
                });
            }
            // 存储故障不是这一条的问题：整批失败，事务随 `tx` 丢弃回滚，一条不写。
            Err(error) if error.retryable() => return Err(error),
            Err(error) => {
                // 丢弃 savepoint 即回滚到这一条之前（rusqlite 默认 DropBehavior::Rollback）。
                drop(savepoint);
                results.push(failed(&item.id, error));
            }
        }
    }
    let events = by_master
        .into_iter()
        .map(|(master, ids)| changed(&tx, &master, ids))
        .collect::<QuestionResult<Vec<ThreadQuestionChangedPayload>>>()?;
    tx.commit()?;
    Ok(Applied {
        value: BatchApplied {
            result: BatchAnswerResult { results },
            held,
        },
        changed: events,
        inbox: inbox.into_iter().collect(),
    })
}

#[cfg(test)]
#[path = "service_batch_tests.rs"]
mod tests;
