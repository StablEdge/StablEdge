//! 提醒事件源的任务图一支：宿主任务引擎的 notify 节点经 [`super::attention::publish`] 发一条
//! [`super::attention::AttentionKind::TaskNotify`]（形状照定时轮的 `ScheduleDone`）。
//!
//! - 标题、正文是节点渲染好的原文（不是 i18n 键），放在 `body_params` 的 [`PARAM_TASK_TITLE`] /
//!   [`PARAM_TASK_BODY`]；标题为空时订阅方用 [`TITLE_TASK_UNTITLED`]（同图形版 `tTasks("title")`）；
//! - 不归属对话：`thread_id`、`stream_id` 为空；`body_params` 另带 [`PARAM_TASK_ID`] / [`PARAM_RUN_ID`]；
//! - 去重键 `task-notify:<run_id>:<node_id>`：同一次运行的同一个节点（含重试）只提醒一次。
//!
//! 尽力而为：没人订阅（图形版窗口在、手机随行没开）时丢掉，不让节点失败（同图形版 notify 节点）。
use std::collections::BTreeMap;

use super::attention::{AttentionEvent, AttentionKind};

/// `body_params` 的键。
pub const PARAM_TASK_TITLE: &str = "title";
pub const PARAM_TASK_BODY: &str = "body";
pub const PARAM_TASK_ID: &str = "task_id";
pub const PARAM_RUN_ID: &str = "run_id";
/// 节点没写标题时的叫法（宿主 i18n 键）。
pub const TITLE_TASK_UNTITLED: &str = "tui:tasks.notify.untitled";
/// 去重键前缀。
pub const TASK_NOTIFY_DEDUPE_PREFIX: &str = "task-notify:";

/// 拼一条任务通知提醒（纯函数）。
pub fn task_notify(
    task_id: &str,
    run_id: &str,
    node_id: &str,
    title: &str,
    body: &str,
) -> AttentionEvent {
    let mut params = BTreeMap::new();
    params.insert(PARAM_TASK_TITLE.to_owned(), title.trim().to_owned());
    params.insert(PARAM_TASK_BODY.to_owned(), body.to_owned());
    params.insert(PARAM_TASK_ID.to_owned(), task_id.to_owned());
    params.insert(PARAM_RUN_ID.to_owned(), run_id.to_owned());
    AttentionEvent {
        kind: AttentionKind::TaskNotify,
        thread_id: String::new(),
        stream_id: String::new(),
        need_id: None,
        title_hint: None,
        body_params: params,
        dedupe_key: format!("{TASK_NOTIFY_DEDUPE_PREFIX}{run_id}:{node_id}"),
    }
}

/// 通知标题原文：节点给的标题，空了按 `locale` 用「任务」。
pub fn task_notify_title(locale: &str, body_params: &BTreeMap<String, String>) -> String {
    body_params
        .get(PARAM_TASK_TITLE)
        .map(|title| title.trim().to_owned())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| stabledge_tui_client::i18n::tf_in(locale, TITLE_TASK_UNTITLED, &[]))
}

/// 通知正文原文（可以为空）。
pub fn task_notify_body(body_params: &BTreeMap<String, String>) -> String {
    body_params
        .get(PARAM_TASK_BODY)
        .cloned()
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_carries_raw_text_and_dedupes_per_node() {
        let event = task_notify("task-1", "run-1", "notify_1", " 日报 ", "已完成");
        assert_eq!(event.kind, AttentionKind::TaskNotify);
        assert!(event.thread_id.is_empty());
        assert_eq!(event.dedupe_key, "task-notify:run-1:notify_1");
        assert_eq!(task_notify_title("zh-CN", &event.body_params), "日报");
        assert_eq!(task_notify_body(&event.body_params), "已完成");
        assert_eq!(event.body_params[PARAM_TASK_ID], "task-1");
    }

    #[test]
    fn empty_title_falls_back_per_locale() {
        let event = task_notify("t", "r", "n", "  ", "");
        assert_eq!(task_notify_title("zh-CN", &event.body_params), "任务");
        assert_eq!(task_notify_title("en-US", &event.body_params), "Task");
    }
}
