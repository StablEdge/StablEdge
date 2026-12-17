//! 「对话正在运行」的宿主侧判定（0.4.7 归档用）。
//!
//! 两张宿主表任意一张登记了就算在跑：
//! - 宿主 turn 表 `security::approval_ticket::turns::global()`：桌面发送、渠道与无人值守轮次；
//! - 流注册表 `AppState::stream_abort`：桌面流，包括取消中的流。
//!
//! 前端的流状态只用来置灰；归档 / 彻底删除以这里的判定为最终兜底。

use crate::state::{ActiveStreamView, AppState};

/// 纯函数：从 `thread_ids` 里挑出正在运行的（保持入参顺序、去重），便于单测。
pub(crate) fn running_among(
    thread_ids: &[String],
    turn_active: impl Fn(&str) -> bool,
    streams: &[ActiveStreamView],
) -> Vec<String> {
    let mut running: Vec<String> = Vec::new();
    for id in thread_ids {
        if running.contains(id) {
            continue;
        }
        if turn_active(id) || streams.iter().any(|stream| &stream.thread_id == id) {
            running.push(id.clone());
        }
    }
    running
}

/// 纯函数：两张表里全部在跑的对话（去重、按 id 排序，输出稳定）。
pub(crate) fn all_among(turn_thread_ids: Vec<String>, streams: &[ActiveStreamView]) -> Vec<String> {
    let mut running = turn_thread_ids;
    running.extend(streams.iter().map(|stream| stream.thread_id.clone()));
    running.sort();
    running.dedup();
    running
}

/// 现在所有在跑的对话（存储迁移前检查：有就拒）。
pub(crate) async fn all_running(state: &AppState) -> Vec<String> {
    let streams = state.stream_abort.read().await.active_streams();
    let turns = crate::security::approval_ticket::turns::global();
    all_among(turns.thread_ids(), &streams)
}

/// 从宿主 turn 表与流注册表取数的薄封装。
pub(crate) async fn running_threads(state: &AppState, thread_ids: &[String]) -> Vec<String> {
    if thread_ids.is_empty() {
        return Vec::new();
    }
    let streams = state.stream_abort.read().await.active_streams();
    let turns = crate::security::approval_ticket::turns::global();
    running_among(thread_ids, |id| turns.get(id).is_some(), &streams)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ActiveStreamStatus;

    fn stream(thread_id: &str) -> ActiveStreamView {
        ActiveStreamView {
            thread_id: thread_id.to_owned(),
            stream_id: format!("stream-{thread_id}"),
            assistant_turn_id: "turn".to_owned(),
            status: ActiveStreamStatus::Cancelling,
        }
    }

    fn ids(raw: &[&str]) -> Vec<String> {
        raw.iter().map(|id| (*id).to_owned()).collect()
    }

    #[test]
    fn turn_table_hit_counts_as_running() {
        let running = running_among(&ids(&["a", "b"]), |id| id == "b", &[]);
        assert_eq!(running, ids(&["b"]));
    }

    #[test]
    fn stream_registry_hit_counts_as_running_even_while_cancelling() {
        let running = running_among(&ids(&["a", "b"]), |_| false, &[stream("a")]);
        assert_eq!(running, ids(&["a"]));
    }

    #[test]
    fn neither_table_means_idle() {
        let running = running_among(&ids(&["a", "b"]), |_| false, &[stream("other")]);
        assert!(running.is_empty());
    }

    #[test]
    fn all_among_merges_both_tables_sorted_and_deduped() {
        let running = all_among(ids(&["b", "a"]), &[stream("a"), stream("c")]);
        assert_eq!(running, ids(&["a", "b", "c"]));
        assert!(all_among(Vec::new(), &[]).is_empty());
    }

    #[test]
    fn hits_keep_input_order_without_duplicates() {
        let running = running_among(&ids(&["b", "a", "b"]), |id| id == "b", &[stream("a")]);
        assert_eq!(running, ids(&["b", "a"]));
    }
}
