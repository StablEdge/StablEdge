//! `questions.*`：问题表的待答汇总、列表、回答、批量回答、作废。走 `thread_question_core`；作废要带
//! `confirm: true`。回答的版本对不上时 core 回 `QUESTION_STATE_CONFLICT`，原样透传，客户端重拉再答。

use serde_json::Value;

use super::params::{
    names, optional, parse, require_confirm, required, required_dto, to_json, token,
};
use crate::commands::thread_question_core::{self as core, QuestionAnswerInput, QuestionVoidInput};
use crate::state::AppState;
use crate::thread_question::types::BatchAnswerItem;
use crate::tui_bridge::protocol::issues::methods;
use crate::tui_bridge::protocol::{BridgeError, BridgeResult};

pub(super) async fn dispatch(state: &AppState, method: &str, params: &Value) -> BridgeResult {
    match method {
        methods::QUESTIONS_PENDING_ALL => Ok(to_json(&core::pending_all(state).await?)),
        methods::QUESTIONS_LIST => {
            let master = required(params, names::MASTER_THREAD_ID)?;
            let status = optional(params, names::STATUS);
            Ok(to_json(&core::list(state, master, status).await?))
        }
        methods::QUESTIONS_ANSWER => {
            let input: QuestionAnswerInput = parse(params, names::PARAMS)?;
            Ok(to_json(&core::answer(state, &token(state)?, input).await?))
        }
        methods::QUESTIONS_ANSWER_BATCH => {
            let batch: Vec<BatchAnswerItem> = required_dto(params, names::ITEMS)?;
            Ok(to_json(
                &core::answer_batch(state, &token(state)?, batch).await?,
            ))
        }
        methods::QUESTIONS_VOID => {
            let input = void_params(params)?;
            Ok(to_json(&core::void(state, &token(state)?, input).await?))
        }
        other => Err(crate::tui_bridge::manage::unsupported(other)),
    }
}

/// `questions.void` 的参数：整份 `{id, reason, base_revision}`，要带确认。
pub(super) fn void_params(params: &Value) -> Result<QuestionVoidInput, BridgeError> {
    let input: QuestionVoidInput = parse(params, names::PARAMS)?;
    require_confirm(params)?;
    Ok(input)
}
