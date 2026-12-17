//! 无窗口轮次的方案收尾：本轮执行的方案定终态（[`settle`]），以及本轮落库后要套到别的轮次
//! 方案卡上的改写（[`cross_turn_marks`]）。
//!
//! 口径同前端 `streamPlanSettle.ts::settlePlanExecution`：成功写 `handed_off`，中止 / 出错回退
//! 待确认；harness 方案由检查点推进，这里不动。帧怎么落段在 [`super`]。

use super::{plan_segments_mut, segment_plan, set_plan, superseded, META_PLAN_EXECUTION};
use crate::commands::agent::headless_transcript::TurnTranscript;
use crate::commands::storage::channel_threads::TurnSegment;
use crate::commands::storage::plan_segments::{
    is_harness, plan_id_of, status, status_of, supersedes_of, with_status, PlanMark,
};

/// 执行轮成功后被执行方案的哪些状态改成 `handed_off`：别的轮次里的原卡还停在待确认
/// （终端确认执行不先改原卡），图形版点执行时原卡先被置为执行中。
pub(super) const HANDOFF_FROM: &[&str] = &[status::AWAITING_CONFIRMATION, status::EXECUTING];

/// 本轮收尾：本轮执行的、仍在 `executing` 的非 harness 方案定终态。
pub(crate) fn settle(transcript: &mut TurnTranscript, succeeded: bool) {
    let ids = executed_ids(transcript.segments());
    if ids.is_empty() {
        return;
    }
    let next = if succeeded {
        status::HANDED_OFF
    } else {
        status::AWAITING_CONFIRMATION
    };
    for segment in plan_segments_mut(transcript.edit_segments()) {
        let changed = match segment_plan(segment) {
            Some(plan)
                if ids.iter().any(|id| id == plan_id_of(plan))
                    && !is_harness(plan)
                    && status_of(plan) == status::EXECUTING =>
            {
                with_status(plan, next)
            }
            _ => continue,
        };
        set_plan(segment, changed);
    }
}

/// 本轮落库后要套到**别的轮次**方案卡上的改写：本轮新方案替代的旧卡置 `superseded`；本轮
/// 正常结束时被执行的方案置 `handed_off`。交给 `plan_segments::apply_plan_marks`。
pub(crate) fn cross_turn_marks(segments: &[TurnSegment], succeeded: bool) -> Vec<PlanMark> {
    let mut marks: Vec<PlanMark> = segments
        .iter()
        .filter_map(segment_plan)
        .filter_map(supersedes_of)
        .map(superseded)
        .collect();
    if succeeded {
        marks.extend(executed_ids(segments).into_iter().map(|plan_id| PlanMark {
            plan_id,
            to: status::HANDED_OFF,
            from: HANDOFF_FROM,
        }));
    }
    marks.dedup();
    marks
}

/// 本轮执行副本上记的方案 id（`metadata.planExecutionId`），按出现顺序去掉相邻重复。
fn executed_ids(segments: &[TurnSegment]) -> Vec<String> {
    let mut ids: Vec<String> = segments
        .iter()
        .filter_map(|segment| {
            segment
                .metadata
                .as_ref()?
                .get(META_PLAN_EXECUTION)?
                .as_str()
        })
        .map(str::to_owned)
        .collect();
    ids.dedup();
    ids
}
