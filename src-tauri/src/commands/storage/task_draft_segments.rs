//! 任务草稿（`task_draft`）段的读取，以及轮次之外（终端桥 `task.draft.save`）对草稿卡的改写。
//!
//! 草稿就是段里的 `metadata.taskDraft`（前端 `chat/chatTaskDraft.ts`）；轮内的写入随整轮重写
//! 落库（`tui_bridge::turn_task_graph`），这里只负责一轮开始时读全段、轮外保存后把最新那张卡
//! 换成存好的草稿（同图形版卡片上点「保存」）。写法同 [`super::plan_segments`]：先按段增量写，
//! 版本冲突重读重算，写不了退回整段保存。

use serde_json::Value;

use super::thread_db::{self, PatchOutcome};
use super::types::thread_err;
use crate::commands::error::SerializableError;
use crate::state::AppState;
use crate::storage::db::thread_content;
use crate::task_graph::constants::{META_TASK_DRAFT, TASK_DRAFT_SEG_TYPE};
use crate::task_graph::draft::segment_metadata;
use crate::task_graph::draft_types::ChatTaskDraft;

const KEY_SEG_TYPE: &str = "segType";
const KEY_SEQ_NO: &str = "seqNo";
const KEY_METADATA: &str = "metadata";
const KEY_TASK_ID: &str = "taskId";

const STEP_OPEN: &str = "task_draft_segments.open_user_db";
const STEP_READ: &str = "task_draft_segments.read";
const STEP_ENCODE: &str = "task_draft_segments.encode";
const STEP_SAVE: &str = "task_draft_segments.save_messages";
/// 版本冲突后重读重算的次数；用尽退回整段保存（同 `plan_segments`）。
const CONFLICT_ATTEMPTS: usize = 3;

fn read_all(conn: &rusqlite::Connection, thread_id: &str) -> Result<Vec<Value>, SerializableError> {
    let raw = thread_db::load_messages(conn, thread_id).map_err(|e| thread_err(STEP_READ, e))?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

/// 这条对话的全部段（前端 `ChatSegment` JSON）；对话还没落库时为空。
pub(crate) async fn load(
    state: &AppState,
    thread_id: &str,
) -> Result<Vec<Value>, SerializableError> {
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.user_root())
        .map_err(|e| thread_err(STEP_OPEN, e))?;
    read_all(&conn, thread_id)
}

fn draft_task_id(segment: &Value) -> Option<&str> {
    if segment.get(KEY_SEG_TYPE).and_then(Value::as_str) != Some(TASK_DRAFT_SEG_TYPE) {
        return None;
    }
    segment
        .get(KEY_METADATA)?
        .get(META_TASK_DRAFT)?
        .get(KEY_TASK_ID)?
        .as_str()
}

/// 该任务序号最大的草稿段换上 `draft` 后的样子：`(下标, 改好的段)`。纯函数，便于对照测试。
pub(crate) fn latest_replaced(segments: &[Value], draft: &ChatTaskDraft) -> Option<(usize, Value)> {
    let (index, segment) = segments
        .iter()
        .enumerate()
        .filter(|(_, segment)| draft_task_id(segment) == Some(draft.task_id.as_str()))
        .max_by_key(|(_, segment)| segment.get(KEY_SEQ_NO).and_then(Value::as_i64).unwrap_or(0))?;
    let mut segment = segment.clone();
    let metadata = segment_metadata(draft);
    match segment.get_mut(KEY_METADATA).and_then(Value::as_object_mut) {
        Some(existing) => {
            existing.insert(
                META_TASK_DRAFT.to_owned(),
                metadata[META_TASK_DRAFT].clone(),
            );
        }
        None => segment[KEY_METADATA] = metadata,
    }
    Some((index, segment))
}

/// 把该任务最新的草稿卡换成 `draft`；这条对话里没有该任务的卡时返回 `false`、不写。
pub(crate) async fn save_latest(
    state: &AppState,
    thread_id: &str,
    draft: &ChatTaskDraft,
) -> Result<bool, SerializableError> {
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.user_root())
        .map_err(|e| thread_err(STEP_OPEN, e))?;
    for _ in 0..CONFLICT_ATTEMPTS {
        let revision =
            thread_content::revision(&conn, thread_id).map_err(|e| thread_err(STEP_READ, e))?;
        let Some((_, segment)) = latest_replaced(&read_all(&conn, thread_id)?, draft) else {
            return Ok(false);
        };
        let outcome =
            thread_db::patch_messages_retrying(&conn, thread_id, &[segment], &[], revision)
                .map_err(thread_db::patch_error)?;
        match outcome {
            PatchOutcome::Saved(_) => return Ok(true),
            PatchOutcome::Conflict => continue,
            PatchOutcome::Refused(_) => break,
        }
    }
    let mut segments = read_all(&conn, thread_id)?;
    let Some((index, segment)) = latest_replaced(&segments, draft) else {
        return Ok(false);
    };
    segments[index] = segment;
    let encoded = serde_json::to_string(&segments).map_err(|e| thread_err(STEP_ENCODE, e))?;
    let count = i64::try_from(segments.len()).unwrap_or(i64::MAX);
    thread_db::save_messages_retrying(&conn, thread_id, &encoded, count, None)
        .map(|_| true)
        .map_err(|e| thread_err(STEP_SAVE, e))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::task_graph::draft::blank_draft;

    fn card(seq: i64, draft: &ChatTaskDraft) -> Value {
        json!({
            "id": format!("seg-t-{seq}"),
            "seqNo": seq,
            "segType": TASK_DRAFT_SEG_TYPE,
            "metadata": {"keep": 1, META_TASK_DRAFT: draft},
        })
    }

    #[test]
    fn replaces_only_the_latest_card_of_that_task() {
        let mine = blank_draft("a");
        let other = blank_draft("b");
        let segments = vec![
            card(1, &mine),
            card(2, &other),
            card(3, &mine),
            json!({"seqNo": 4}),
        ];
        let mut saved = mine.clone();
        saved.saved_at = Some("2025-01-01T00:00:00.000Z".into());
        let (index, segment) = latest_replaced(&segments, &saved).expect("has a card");
        assert_eq!(index, 2);
        assert_eq!(segment["metadata"]["keep"], json!(1));
        assert_eq!(
            segment["metadata"][META_TASK_DRAFT]["savedAt"],
            json!("2025-01-01T00:00:00.000Z")
        );
    }

    #[test]
    fn no_card_for_the_task_means_no_write() {
        let segments = vec![card(1, &blank_draft("a"))];
        assert!(latest_replaced(&segments, &blank_draft("b")).is_none());
    }
}
