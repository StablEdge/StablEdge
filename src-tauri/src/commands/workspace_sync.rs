//! 工作区运行时同步（`fs_guard` 放行根与 sidecar scope）：工作区命令与终端宿主桥共用。
//!
//! 从 `commands/workspace.rs` 移出，那边的 Tauri command 只在 GUI 宿主编译，这里纯终端也要。

use crate::state::{push_scope_if_changed, AppState, ScopeIdentity};
use crate::storage::workspace_runtime::{
    apply_workspace_to_guard, window_scopes, WorkspaceRuntime,
};

/// 持久化的当前项目 + 各窗口登记的项目 → `fs_guard` 与 sidecar scope。
///
/// scope 推送去抖并与该端口已推内容比对：同一项目内来回切对话不再重推；被后续切换
/// 取代的那次直接返回（最后一次会按当时的持久化状态推送，已包含它的改动）。
pub(crate) async fn sync_runtime(state: &AppState) -> Result<(), String> {
    let runtime = WorkspaceRuntime::load(&state.user_root())?;
    let (window_roots, window_remote) = window_scopes(&state.user_root());
    {
        let mut guard = state.fs_guard.write().await;
        apply_workspace_to_guard(&mut guard, &runtime);
        guard.set_window_scopes(window_roots, window_remote);
    }
    if let Some(generation) = *state.sidecar_generation.read().await {
        let uc = state.user_config.clone();
        let ur = state.user_root();
        let identity = ScopeIdentity::from_state(state);
        match push_scope_if_changed(generation, &uc, &ur, &identity).await {
            Ok(outcome) => tracing::debug!(?outcome, "workspace scope sync"),
            Err(e) => tracing::warn!("workspace scope push: {}", e),
        }
    }
    Ok(())
}
