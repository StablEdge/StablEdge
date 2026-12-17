//! 删除工作区时逐个清掉它绑定会话在 user.db 里的行，并收集事务提交后要广播的变更。

use super::workspace_ops::{delete_ignore_missing_table, is_missing_table_error};
use crate::task_sched::thread::events::Changes as ScheduleChanges;
use crate::thread_question::types::ThreadQuestionChangedPayload;
use rusqlite::params;

/// 一次工作区删除事务里的会话清理状态；`notify` 必须在事务提交后调用。
pub(super) struct ThreadPurge {
    link_masters: Vec<String>,
    question_events: Vec<ThreadQuestionChangedPayload>,
    schedule_changes: ScheduleChanges,
    now_ms: i64,
}

impl ThreadPurge {
    pub(super) fn new() -> Self {
        Self {
            link_masters: Vec::new(),
            question_events: Vec::new(),
            schedule_changes: ScheduleChanges::default(),
            now_ms: chrono::Utc::now().timestamp_millis(),
        }
    }

    /// 删一个会话的内容、附属表与会话行；辅助表缺失时容错跳过。
    pub(super) fn purge(
        &mut self,
        tx: &rusqlite::Connection,
        thread_id: &str,
    ) -> Result<(), String> {
        crate::storage::db::thread_content::delete(tx, thread_id)
            .map_err(|e| format!("delete thread content: {e}"))?;
        delete_ignore_missing_table(
            tx,
            "DELETE FROM thread_backup WHERE thread_id = ?1",
            thread_id,
        )?;
        delete_ignore_missing_table(
            tx,
            "DELETE FROM workspace_thread WHERE thread_id = ?1",
            thread_id,
        )?;
        delete_ignore_missing_table(
            tx,
            "DELETE FROM thread_context_cycle WHERE thread_id = ?1",
            thread_id,
        )?;
        delete_ignore_missing_table(
            tx,
            "DELETE FROM thread_turn_interrupt WHERE thread_id = ?1",
            thread_id,
        )?;
        match crate::storage::db::subagent_sandbox::release_thread(tx, thread_id) {
            Err(e) if !is_missing_table_error(&e) => return Err(format!("release sandbox: {e}")),
            _ => {}
        }
        match crate::storage::db::subagent_idle::delete_thread(tx, thread_id) {
            Err(e) if !is_missing_table_error(&e) => {
                return Err(format!("drop idle subagents: {e}"))
            }
            _ => {}
        }
        match crate::storage::db::peer_message::delete_thread(tx, thread_id) {
            Err(e) if !is_missing_table_error(&e) => {
                return Err(format!("drop peer messages: {e}"))
            }
            _ => {}
        }
        match crate::storage::db::thread_memory::delete_thread(tx, thread_id) {
            Err(e) if !is_missing_table_error(&e) => {
                return Err(format!("drop thread memory: {e}"))
            }
            _ => {}
        }
        match crate::storage::db::thread_link::delete_thread(tx, thread_id) {
            Ok(masters) => self.link_masters.extend(masters),
            Err(e) if !is_missing_table_error(&e) => return Err(format!("drop thread link: {e}")),
            Err(_) => {}
        }
        match crate::storage::db::thread_error_notice::delete_thread(tx, thread_id) {
            Err(e) if !is_missing_table_error(&e) => {
                return Err(format!("drop thread error notice: {e}"))
            }
            _ => {}
        }
        match crate::storage::db::thread_outbox::delete_thread(tx, thread_id) {
            Err(e) if !is_missing_table_error(&e) => return Err(format!("drop outbox: {e}")),
            _ => {}
        }
        match crate::thread_question::service::cascade_thread_deleted(tx, thread_id, self.now_ms) {
            Ok(events) => self.question_events.extend(events),
            Err(e) if !is_missing_table_error(&e) => return Err(format!("drop questions: {e}")),
            Err(_) => {}
        }
        match crate::task_sched::thread::cascade::cascade_thread_deleted(tx, thread_id, self.now_ms)
        {
            Ok(changes) => self.schedule_changes.extend(changes),
            Err(e) if !is_missing_table_error(&e) => return Err(format!("drop schedules: {e}")),
            Err(_) => {}
        }
        tx.execute("DELETE FROM thread WHERE id = ?1", params![thread_id])
            .map_err(|e| format!("delete thread: {e}"))?;
        Ok(())
    }

    /// 事务提交后广播：前端重拉时才看得到删除后的分组。
    pub(super) fn notify(mut self) {
        self.link_masters.sort();
        self.link_masters.dedup();
        crate::thread_link::service::notify_changed(&self.link_masters);
        crate::thread_question::service::notify(&self.question_events, &[]);
        crate::task_sched::thread::events::notify(&self.schedule_changes);
    }
}
