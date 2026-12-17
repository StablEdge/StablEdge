//! 发往 Sidecar 前的请求校验：真实模型选择、问题回传轮的引用、定时轮的运行 id。

use crate::commands::error::SerializableError;
use crate::thread_question::constants::QUESTION_PENDING_MAX;
use crate::thread_question::types::QuestionAnswerRef;

use super::{SendMessageRequest, SystemOrigin};

pub(crate) const MODEL_SELECTION_REQUIRED: &str = "AGENT_MODEL_SELECTION_REQUIRED";

/// 校验调用方明确选择了真实模型；合法 key 原样返回，不由宿主改写。
pub(crate) fn require_real_model_key(model_key: Option<&str>) -> Result<&str, SerializableError> {
    let Some(model_key) = model_key else {
        return Err(model_selection_required());
    };
    let candidate = model_key.trim();
    if candidate.is_empty() || candidate.eq_ignore_ascii_case("auto") {
        return Err(model_selection_required());
    }
    Ok(model_key)
}

fn model_selection_required() -> SerializableError {
    SerializableError::new(
        MODEL_SELECTION_REQUIRED,
        "必须显式选择真实模型，model_key 不能缺失、为空或为 auto",
    )
}

impl SendMessageRequest {
    /// 问题回传轮：引用非空、不超过待答上限、有回答正文；其它轮不得带引用。问题原文是
    /// 数据，透传前中和伪造标签。
    pub(super) fn checked_question_answers(
        &self,
    ) -> Result<Option<Vec<QuestionAnswerRef>>, SerializableError> {
        let refs = self.question_answers.as_deref().unwrap_or_default();
        if self.system_origin != Some(SystemOrigin::QuestionAnswer) {
            if refs.is_empty() {
                return Ok(None);
            }
            return Err(SerializableError::validation(
                "question_answers requires system_origin question_answer",
            ));
        }
        if refs.is_empty() || refs.len() > QUESTION_PENDING_MAX || self.message.trim().is_empty() {
            return Err(SerializableError::validation(format!(
                "question_answer turns need an answer body and 1..={QUESTION_PENDING_MAX} question refs"
            )));
        }
        Ok(Some(
            refs.iter()
                .map(|item| QuestionAnswerRef {
                    text: crate::peer::format::neutralize(&item.text),
                    ..item.clone()
                })
                .collect(),
        ))
    }

    /// 定时轮：`system_origin = scheduled_task` 当且仅当带非空 `schedule_run_id`，且必须是无人值守轮。
    /// 认领核对在 `schedule_turn::authorize`（要查库），这里只管形状。
    pub(crate) fn checked_schedule_run_id(&self) -> Result<Option<String>, SerializableError> {
        let run_id = self
            .schedule_run_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty());
        let scheduled = self.system_origin == Some(SystemOrigin::ScheduledTask);
        match (scheduled, run_id) {
            (false, None) => Ok(None),
            (false, Some(_)) => Err(SerializableError::validation(
                "schedule_run_id requires system_origin scheduled_task",
            )),
            (true, None) => Err(SerializableError::validation(
                "scheduled_task turns need a schedule_run_id",
            )),
            (true, Some(_)) if self.unattended != Some(true) => Err(SerializableError::validation(
                "scheduled_task turns must be unattended",
            )),
            (true, Some(id)) => Ok(Some(id.to_owned())),
        }
    }
}
