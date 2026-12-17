//! 终端任务档的草稿方法：`task.draft.list` 看这条对话里的各任务草稿、`task.draft.get` 取一份的
//! 图快照、`task.draft.save` 存进任务中心（同图形版草稿卡上点「保存」）。
//!
//! 只做包装：草稿簿、存盘、冲突检查都在 `crate::task_graph`，草稿卡改写在
//! `commands::storage::task_draft_segments`。方法名、字段名在 `protocol::task_draft`。

use serde_json::{json, Value};

use super::protocol::task_draft::{fields, methods};
use super::protocol::{codes, optional_str, required_str, BridgeError, BridgeResult};
use super::threads::{ensure_logged_in, notify_thread, validate_thread_id};
use super::turn_slot;
use crate::commands::storage::task_draft_segments;
use crate::task_graph::applier::snapshot;
use crate::task_graph::codes::OpError;
use crate::task_graph::draft::{display_name, DraftBook};
use crate::task_graph::draft_types::ChatTaskDraft;
use crate::task_graph::{ops, persist};

/// 这个方法归不归这里分派。
pub(super) fn handles(method: &str) -> bool {
    [
        methods::TASK_DRAFT_LIST,
        methods::TASK_DRAFT_GET,
        methods::TASK_DRAFT_SAVE,
    ]
    .contains(&method)
}

pub(super) async fn dispatch(method: &str, params: &Value) -> BridgeResult {
    let thread_id = validate_thread_id(required_str(params, fields::THREAD_ID)?)?.to_owned();
    let state = crate::host::app_state();
    ensure_logged_in(state).await?;
    if method == methods::TASK_DRAFT_SAVE {
        // 占住这条对话：一轮正在跑时它自己会改草稿卡，这里不和它抢（回 `TURN_BUSY`）。
        let _slot = turn_slot::acquire(&thread_id).await?;
        let book = load_book(&thread_id).await?;
        let draft = pick(&book, optional_str(params, fields::TASK_ID))?;
        return save(&thread_id, draft).await;
    }
    let book = load_book(&thread_id).await?;
    if method == methods::TASK_DRAFT_LIST {
        return Ok(json!({
            fields::CURRENT_TASK_ID: book.current().map(|draft| draft.task_id.clone()),
            fields::DRAFTS: ops::draft_list(&book),
        }));
    }
    let draft = pick(&book, optional_str(params, fields::TASK_ID))?;
    Ok(json!({
        fields::TASK_ID: draft.task_id,
        fields::NAME: display_name(draft),
        fields::SAVED: draft.saved_at.is_some(),
        fields::DIRTY: draft.dirty,
        fields::SAVED_AT: draft.saved_at,
        fields::GRAPH: snapshot(draft),
    }))
}

fn op_error(error: OpError) -> BridgeError {
    BridgeError::from(error.into_serializable())
}

async fn load_book(thread_id: &str) -> Result<DraftBook, BridgeError> {
    let segments = task_draft_segments::load(crate::host::app_state(), thread_id).await?;
    Ok(DraftBook::from_segments(&segments))
}

/// 指定任务的草稿；没指定就是当前任务。
fn pick<'a>(book: &'a DraftBook, task_id: Option<&str>) -> Result<&'a ChatTaskDraft, BridgeError> {
    let found = match task_id.map(str::trim).filter(|id| !id.is_empty()) {
        Some(task_id) => book.get(task_id),
        None => book.current(),
    };
    found.ok_or_else(|| op_error(ops::task_not_found()))
}

async fn save(thread_id: &str, draft: &ChatTaskDraft) -> BridgeResult {
    let ctx = crate::host::context().map_err(|error| BridgeError::new(codes::NOT_READY, error))?;
    let saved = persist::save_draft(ctx, draft).await.map_err(op_error)?;
    task_draft_segments::save_latest(crate::host::app_state(), thread_id, &saved.draft).await?;
    // 图形版开着这条对话时据此重读，草稿卡换成已保存。
    notify_thread(thread_id, false);
    Ok(json!({
        fields::TASK_ID: saved.draft.task_id,
        fields::NAME: display_name(&saved.draft),
        fields::SAVED_AT: saved.draft.saved_at,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_graph::draft::blank_draft;

    #[test]
    fn only_draft_methods_are_handled() {
        assert!(handles(methods::TASK_DRAFT_LIST));
        assert!(handles(methods::TASK_DRAFT_SAVE));
        assert!(!handles("task.review.list"));
    }

    #[test]
    fn pick_defaults_to_the_current_task_and_reports_unknown_ones() {
        let mut book = DraftBook::default();
        let older = blank_draft("a");
        let newer = blank_draft("b");
        book.write(older.clone());
        book.write(newer.clone());
        assert_eq!(pick(&book, None).expect("current").task_id, newer.task_id);
        assert_eq!(
            pick(&book, Some(" ")).expect("blank = current").task_id,
            newer.task_id
        );
        assert_eq!(
            pick(&book, Some(&older.task_id)).expect("named").task_id,
            older.task_id
        );
        let missing = pick(&book, Some("task_none")).expect_err("unknown task");
        assert_eq!(
            missing.code,
            crate::task_graph::codes::TASK_GRAPH_OP_NODE_NOT_FOUND
        );
    }
}
