//! `thread_*` 域命令实现：DB-backed thread CRUD 与消息 I/O。
//!
//! IPC wire shape 保持不变；底层真源从 `conversations/*.json` 切到
//! `user.db` 的 `thread` / `segment` / `thread_backup` 表。旧 JSON 只在 DB
//! 为空时导入一次，`in/` / `out/manifest.json` 仍属于附件/产出域。

use crate::commands::error::CommandResult;
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use tauri::State;

pub(super) use super::conversations_support::with_thread_db;
use super::conversations_support::{messages_changed, PATCH_UNSUPPORTED, REVISION_CONFLICT};
use super::thread_db_locked::with_thread_db_locked;
use super::types::{thread_err, ThreadCacheMetadataPatch, ThreadInfo};
use super::{thread_db, thread_paging};
use crate::storage::db::thread_content;

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadUpdateRequest {
    pub id: String,
    pub title: Option<String>,
    pub is_pinned: Option<bool>,
    pub summary: Option<String>,
    pub cache_epoch: Option<u64>,
    pub history_trim_fingerprint: Option<String>,
    pub structure_fingerprint: Option<String>,
    pub scope_fingerprint: Option<String>,
    pub cache_metadata: Option<ThreadCacheMetadataPatch>,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadMessagesLoadPageRequest {
    pub thread_id: String,
    pub before_seq_no: Option<i64>,
    pub limit: Option<u32>,
    pub max_bytes: Option<u32>,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadMessagesLoadPageResponse {
    pub segments_json: String,
    pub has_more: bool,
    pub min_seq_no: Option<i64>,
    pub max_seq_no: Option<i64>,
    pub total_count: usize,
    pub revision: i64,
}

#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadUserMessageSummary {
    pub id: String,
    pub turn_id: String,
    pub seq_no: i64,
    pub created_at: i64,
    pub content: String,
    /// 这条消息得到的回复所用的模型，右侧导航据此标出模型切换。
    pub model_key: Option<String>,
    /// 来源（普通 / 来信 / 子代理 / 其它系统轮），导航据此画来源标签行。
    pub origin: super::thread_user_source::ThreadUserMessageOrigin,
}

/// 列出所有 thread，按 `(pinned, updated_at DESC)` 排序。
#[tauri::command]
#[specta::specta]
pub async fn thread_list(state: State<'_, AppState>) -> CommandResult<Vec<ThreadInfo>> {
    with_thread_db(&state, "thread_list.join", |conn| {
        thread_db::list_threads(conn).map_err(|e| thread_err("thread_list.db", e))
    })
    .await
}

/// 创建 thread；同 id 已存在时直接返回已有条目。
///
/// `hidden` 为可选扩参（向后兼容，落地标准 §2.4）：`Some(true)` 时设置
/// `thread.is_hidden = 1`（v6），用于子代理执行过程线程（`subagent-` 前缀）
/// ——不进 `thread_list` 侧栏列表，仅经 sub_agent 标签页按 id 查看。`parent_thread_id` 同为可选扩参：
/// 子代理线程记下父对话，删父对话时连带删掉（`thread_db::mark_hidden_child`）。
#[tauri::command]
#[specta::specta]
pub async fn thread_create(
    state: State<'_, AppState>,
    id: String,
    title: String,
    workspace_uuid: Option<String>,
    hidden: Option<bool>,
    parent_thread_id: Option<String>,
    scope_token: AccountScopeToken,
) -> CommandResult<ThreadInfo> {
    let _scope_guard = account_write_guard(&state, &scope_token, "thread_create").await?;
    super::thread_manage::create_in_scope(
        &state,
        id,
        title,
        workspace_uuid,
        hidden == Some(true),
        parent_thread_id,
    )
    .await
}

/// 更新 thread 的基础信息与缓存前缀元数据。
#[tauri::command]
#[specta::specta]
pub async fn thread_update(
    state: State<'_, AppState>,
    request: ThreadUpdateRequest,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let (model_config_fingerprint, cache_boundary_pending) = request
        .cache_metadata
        .map(|patch| (patch.model_config_fingerprint, patch.cache_boundary_pending))
        .unwrap_or((None, None));
    let patch = thread_db::ThreadUpdatePatch {
        title: request.title,
        is_pinned: request.is_pinned,
        summary: request.summary,
        cache_epoch: request.cache_epoch,
        history_trim_fingerprint: request.history_trim_fingerprint,
        structure_fingerprint: request.structure_fingerprint,
        scope_fingerprint: request.scope_fingerprint,
        model_config_fingerprint,
        cache_boundary_pending,
    };
    // 先核对作用域令牌；主体（锁、写库、通知）与终端桥、手机随行共用，见 `thread_manage`。
    let _scope_guard = account_write_guard(&state, &scope_token, "thread_update").await?;
    super::thread_manage::update_in_scope(&state, request.id, patch)
        .await
        .map(|_| ())
}

/// 删除 thread。DB 删除是强语义；旧附件/产出目录清理 best-effort。
/// `cascade_subagents` 缺省 false：只有用户主动删的入口（侧栏删除、手机随行删除）传 true，
/// 连带删它的子代理对话；分叉回滚、团队办公室、任务构建器等自动删除不传（Q-286-6）。
#[tauri::command]
#[specta::specta]
pub async fn thread_delete(
    state: State<'_, AppState>,
    id: String,
    scope_token: AccountScopeToken,
    cascade_subagents: Option<bool>,
) -> CommandResult<()> {
    let _scope_guard = account_write_guard(&state, &scope_token, "thread_delete").await?;
    let cascade = cascade_subagents.unwrap_or(false);
    super::thread_manage::delete_in_scope(&state, &id, cascade).await
}

/// 读取 thread 的消息 JSON 数组。
#[tauri::command]
#[specta::specta]
pub async fn thread_messages_load(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<String> {
    with_thread_db(&state, "thread_messages_load.join", move |conn| {
        thread_db::load_messages(conn, &thread_id)
            .map_err(|e| thread_err("thread_messages_load.db", e))
    })
    .await
}

/// 返回 thread 的尾部分页；cursor 本身不包含在结果中。
#[tauri::command]
#[specta::specta]
pub async fn thread_messages_load_page(
    state: State<'_, AppState>,
    request: ThreadMessagesLoadPageRequest,
) -> CommandResult<ThreadMessagesLoadPageResponse> {
    with_thread_db(&state, "thread_messages_load_page.join", move |conn| {
        let snapshot = conn
            .unchecked_transaction()
            .map_err(|e| thread_err("page.begin", e))?;
        let conn = &*snapshot;
        let revision = thread_content::revision(conn, &request.thread_id)
            .map_err(|e| thread_err("thread_messages_load_page.revision", e))?;
        let rows = thread_paging::page_rows(
            conn,
            &request.thread_id,
            request.before_seq_no,
            request.limit,
            request.max_bytes,
        )
        .map_err(|e| thread_err("thread_messages_load_page.rows", e))?;
        let page = match rows {
            Some(page) => page,
            None => {
                let raw = thread_db::load_messages(conn, &request.thread_id)
                    .map_err(|e| thread_err("thread_messages_load_page.db", e))?;
                thread_paging::page_messages(
                    &raw,
                    request.before_seq_no,
                    request.limit,
                    request.max_bytes,
                )
                .map_err(|e| thread_err("thread_messages_load_page.parse", e))?
            }
        };
        snapshot.commit().map_err(|e| thread_err("page.end", e))?;
        Ok(ThreadMessagesLoadPageResponse {
            segments_json: page.segments_json,
            has_more: page.has_more,
            min_seq_no: page.min_seq_no,
            max_seq_no: page.max_seq_no,
            total_count: page.total_count,
            revision,
        })
    })
    .await
}

/// 返回当前 thread 的全部用户消息轻量索引，不向 WebView 传输 assistant/tool 正文。
#[tauri::command]
#[specta::specta]
pub async fn thread_user_messages_list(
    state: State<'_, AppState>,
    thread_id: String,
) -> CommandResult<Vec<ThreadUserMessageSummary>> {
    with_thread_db(&state, "thread_user_messages_list.join", move |conn| {
        super::thread_projection::user_index(conn, &thread_id)
            .map(|messages| messages.into_iter().map(Into::into).collect())
            .map_err(|e| thread_err("thread_user_messages_list.db", e))
    })
    .await
}

/// 写入 thread 的消息 JSON 数组并更新 `msg_count` / `updated_at`。
#[tauri::command]
#[specta::specta]
pub async fn thread_messages_save(
    state: State<'_, AppState>,
    thread_id: String,
    data: String,
    expected_revision: Option<i64>,
    scope_token: Option<crate::state::AccountScopeToken>,
) -> CommandResult<i64> {
    // 解析和计数都在阻塞线程，原始字符串不跟着已解析的数组排队等写锁。
    let (segments, msg_count) = tokio::task::spawn_blocking(move || {
        let rows: Vec<serde_json::Value> =
            serde_json::from_str(&data).map_err(|e| thread_err("thread_messages_save.parse", e))?;
        drop(data);
        let count = rows
            .iter()
            .filter_map(|s| s.get("id")?.as_str())
            .filter(|id| !id.is_empty())
            .count() as i64;
        Ok::<_, crate::commands::error::SerializableError>((rows, count))
    })
    .await
    .map_err(|e| thread_err("thread_messages_save.join", e))??;
    let (op, join) = ("thread_messages_save", "thread_messages_save.join");
    let changed = thread_id.clone();
    with_thread_db_locked(&state, scope_token.as_ref(), op, join, move |conn| {
        thread_db::save_parsed_retrying(conn, &thread_id, &segments, msg_count, expected_revision)
            .map_err(|e| thread_err("thread_messages_save.db", e))?
            .ok_or_else(|| {
                thread_err(
                    "thread_messages_save.revision_conflict",
                    std::io::Error::other(REVISION_CONFLICT),
                )
            })
    })
    .await
    .inspect(|_| messages_changed(&changed))
}

/// 只写自上次保存以来变化的段：`upserts_json` 是变化段的 JSON 数组，`removed_ids` 是被删除
/// 的段 id。`expected_revision` 必填，与库内正文版本不符时返回 revision 冲突。
#[tauri::command]
#[specta::specta]
pub async fn thread_messages_patch(
    state: State<'_, AppState>,
    thread_id: String,
    upserts_json: String,
    removed_ids: Vec<String>,
    expected_revision: i64,
    scope_token: Option<crate::state::AccountScopeToken>,
) -> CommandResult<i64> {
    let upserts: Vec<serde_json::Value> = serde_json::from_str(&upserts_json)
        .map_err(|e| thread_err("thread_messages_patch.parse", e))?;

    let (op, join) = ("thread_messages_patch", "thread_messages_patch.join");
    let changed = thread_id.clone();
    with_thread_db_locked(&state, scope_token.as_ref(), op, join, move |conn| {
        let outcome = thread_db::patch_messages_retrying(
            conn,
            &thread_id,
            &upserts,
            &removed_ids,
            expected_revision,
        )
        .map_err(thread_db::patch_error)?;
        match outcome {
            thread_db::PatchOutcome::Saved(revision) => Ok(revision),
            thread_db::PatchOutcome::Conflict => Err(thread_err(
                "thread_messages_patch.revision_conflict",
                std::io::Error::other(REVISION_CONFLICT),
            )),
            thread_db::PatchOutcome::Refused(reason) => Err(thread_err(
                "thread_messages_patch.unsupported",
                std::io::Error::other(format!("{PATCH_UNSUPPORTED}: {reason:?}")),
            )),
        }
    })
    .await
    .inspect(|_| messages_changed(&changed))
}

/// 写入消息备份（供"重新生成"前留分支底稿用）。
#[tauri::command]
#[specta::specta]
pub async fn thread_messages_backup(
    state: State<'_, AppState>,
    thread_id: String,
    data: String,
    scope_token: Option<crate::state::AccountScopeToken>,
) -> CommandResult<()> {
    let (op, join) = ("thread_messages_backup", "thread_messages_backup.join");
    with_thread_db_locked(&state, scope_token.as_ref(), op, join, move |conn| {
        thread_db::save_backup(conn, &thread_id, &data)
            .map_err(|e| thread_err("thread_messages_backup.db", e))
    })
    .await
}
