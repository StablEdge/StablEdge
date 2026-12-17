//! 一条对话里的任务草稿（前端 `chat/chatTaskDraft.ts`）。
//!
//! 草稿没有独立存储：它就是会话里 `task_draft` 段的 `metadata.taskDraft`。一个会话可以有多个任务，
//! 按 `taskId` 区分；每个改过某任务的助手轮次各留一张该任务的卡片，「当前任务」= 序号最大的那张。
//! [`DraftBook`] 是一轮开始时从库里读出的各任务最新草稿（最近的在前），本轮改图在它上面进行。

use serde_json::{json, Value};

use super::constants::{
    text_keys, BASE36_RADIX, META_TASK_DRAFT, TASK_DRAFT_SEG_TYPE, TASK_ID_PREFIX,
    TASK_ID_RANDOM_LEN,
};
use super::convert::task_graph_to_flow;
use super::draft_types::{ChatTaskDraft, TaskMeta};
use super::messages;
use crate::commands::task_storage::types::{TaskGraph, TaskNode};

const KEY_SEG_TYPE: &str = "segType";
const KEY_SEQ_NO: &str = "seqNo";
const KEY_METADATA: &str = "metadata";
const BLANK_START_ID: &str = "start";
const BLANK_END_ID: &str = "end";

/// `task_{毫秒 base36}_{6 位随机 base36}`（前端 `makeTaskId`）。
pub(crate) fn make_task_id(now_ms: u64) -> String {
    let random: String = (0..TASK_ID_RANDOM_LEN)
        .map(|_| {
            let digit = rand::random::<u32>() % BASE36_RADIX;
            std::char::from_digit(digit, BASE36_RADIX).unwrap_or('0')
        })
        .collect();
    format!(
        "{TASK_ID_PREFIX}{}_{random}",
        super::applier::base36(now_ms)
    )
}

pub(crate) fn now_ms() -> u64 {
    u64::try_from(chrono::Utc::now().timestamp_millis()).unwrap_or_default()
}

pub(crate) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// 新建任务的初始图：只有 start / end 锚点（`BLANK_TASK_GRAPH`）。
pub(crate) fn blank_graph() -> TaskGraph {
    TaskGraph {
        nodes: vec![
            TaskNode::Start {
                id: BLANK_START_ID.to_owned(),
                config: Default::default(),
            },
            TaskNode::End {
                id: BLANK_END_ID.to_owned(),
                config: Default::default(),
            },
        ],
        edges: Vec::new(),
        layout: Default::default(),
    }
}

/// 空白草稿（`blankTaskDraft`）。
pub(crate) fn blank_draft(name: &str) -> ChatTaskDraft {
    let (nodes, edges) = task_graph_to_flow(&blank_graph());
    ChatTaskDraft {
        task_id: make_task_id(now_ms()),
        created_at: now_iso(),
        workspace: None,
        saved_at: None,
        dirty: false,
        nodes,
        edges,
        meta: TaskMeta::blank(name),
        extra: Default::default(),
    }
}

/// 显示名：名字去空白，空了用「未命名任务」。
pub(crate) fn display_name(draft: &ChatTaskDraft) -> String {
    let name = draft.meta.name.trim();
    if name.is_empty() {
        messages::render(text_keys::UNTITLED, &[])
    } else {
        name.to_owned()
    }
}

/// 一段前端段 JSON 里的草稿；不是草稿段或形状不对为 `None`（`readTaskDraft`）。
pub(crate) fn read_segment(segment: &Value) -> Option<ChatTaskDraft> {
    if segment.get(KEY_SEG_TYPE).and_then(Value::as_str) != Some(TASK_DRAFT_SEG_TYPE) {
        return None;
    }
    let draft = segment.get(KEY_METADATA)?.get(META_TASK_DRAFT)?;
    serde_json::from_value(draft.clone()).ok()
}

/// 草稿段的 `metadata`。
pub(crate) fn segment_metadata(draft: &ChatTaskDraft) -> Value {
    json!({ META_TASK_DRAFT: draft })
}

/// 一条对话里各任务的最新草稿，最近的在前（首项即当前任务）。
#[derive(Debug, Clone, Default)]
pub(crate) struct DraftBook {
    drafts: Vec<ChatTaskDraft>,
}

impl DraftBook {
    /// 从整条对话的段（任意顺序）建：按 `seqNo` 排，后写的同任务草稿盖掉先写的（`threadTaskDrafts`）。
    pub fn from_segments(segments: &[Value]) -> Self {
        let mut ordered: Vec<&Value> = segments.iter().collect();
        ordered.sort_by_key(|seg| seg.get(KEY_SEQ_NO).and_then(Value::as_i64).unwrap_or(0));
        let mut book = Self::default();
        for segment in ordered {
            if let Some(draft) = read_segment(segment) {
                book.write(draft);
            }
        }
        book
    }

    pub fn drafts(&self) -> &[ChatTaskDraft] {
        &self.drafts
    }

    /// 当前任务的草稿；还没有任何任务时为 `None`。
    pub fn current(&self) -> Option<&ChatTaskDraft> {
        self.drafts.first()
    }

    pub fn get(&self, task_id: &str) -> Option<&ChatTaskDraft> {
        self.drafts.iter().find(|draft| draft.task_id == task_id)
    }

    /// 写入一份草稿并使其成为当前任务。
    pub fn write(&mut self, draft: ChatTaskDraft) {
        self.drafts.retain(|item| item.task_id != draft.task_id);
        self.drafts.insert(0, draft);
    }
}

#[cfg(test)]
#[path = "draft_tests.rs"]
mod tests;
