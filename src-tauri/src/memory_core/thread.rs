//! 会话级记忆（memory scope `thread`）：查看、编辑、删除。
//!
//! 只影响这一个对话，与 Agent 的写入同一套校验（上限、修订号）；改完广播 `thread_memory_changed`，
//! 同一对话开在别的窗口、别的终端时一起刷新（不另发 `settings_changed`）。下一轮的 head 自然带上新值。

use crate::commands::error::{CommandResult, SerializableError};
use crate::host::context::HostContext;
use crate::recall::thread_memory::{self, ThreadMemoryChange, ThreadMemoryEntry};

use super::{with_db, MEMORY_NOT_FOUND, MEMORY_REVISION_CONFLICT};

/// 没找到 / 修订号不符映射成与长期记忆面板相同的错误码，前端共用提示文案。
pub(super) fn thread_applied(
    thread_id: &str,
    result: ThreadMemoryChange<ThreadMemoryEntry>,
) -> CommandResult<ThreadMemoryEntry> {
    match result {
        ThreadMemoryChange::Applied(entry) => {
            thread_memory::notify_changed(thread_id);
            Ok(entry)
        }
        ThreadMemoryChange::NotFound => Err(SerializableError::new(
            MEMORY_NOT_FOUND,
            "thread memory entry no longer exists",
        )),
        ThreadMemoryChange::Conflict { actual_revision } => Err(SerializableError::new(
            MEMORY_REVISION_CONFLICT,
            format!("thread memory entry changed elsewhere (revision {actual_revision})"),
        )),
    }
}

/// 列出这个对话的全部会话级记忆（按写入先后）。
pub(crate) async fn thread_list(
    ctx: &HostContext,
    thread_id: String,
) -> CommandResult<Vec<ThreadMemoryEntry>> {
    with_db(ctx, false, move |conn| {
        thread_memory::list(conn, &thread_id)
    })
    .await
}

/// 改一条的正文；修订号不符返回 `MEMORY_REVISION_CONFLICT`（Agent 刚改过），超上限返回额度错误。
pub(crate) async fn thread_update(
    ctx: &HostContext,
    thread_id: String,
    id: String,
    expected_revision: i64,
    text: String,
) -> CommandResult<ThreadMemoryEntry> {
    let target = thread_id.clone();
    let result = with_db(ctx, false, move |conn| {
        thread_memory::update(conn, &target, &id, expected_revision, &text)
    })
    .await?;
    thread_applied(&thread_id, result)
}

/// 删一条；修订号不符返回冲突。
pub(crate) async fn thread_delete(
    ctx: &HostContext,
    thread_id: String,
    id: String,
    expected_revision: i64,
) -> CommandResult<ThreadMemoryEntry> {
    let target = thread_id.clone();
    let result = with_db(ctx, false, move |conn| {
        thread_memory::forget(conn, &target, &id, expected_revision)
    })
    .await?;
    thread_applied(&thread_id, result)
}
