//! `thread_search` 命令薄入口：逻辑在 [`super::thread_search_core`]（终端桥 `threads.search` 共用）。

use crate::commands::error::CommandResult;
use crate::state::AppState;
use tauri::State;

pub use super::thread_search_core::ThreadSearchHit;
use super::thread_search_core::{search, THREAD_SEARCH_RESULT_LIMIT};

#[tauri::command]
#[specta::specta]
pub async fn thread_search(
    state: State<'_, AppState>,
    query: String,
) -> CommandResult<Vec<ThreadSearchHit>> {
    search(&state, &query, THREAD_SEARCH_RESULT_LIMIT).await
}
