use std::sync::Arc;

/// 插件工作区服务；动作事件经宿主接口发给所有窗口（图形版下直通 tauri `emit`）。
pub(super) fn build(
    account_scope: Arc<crate::state::AccountScope>,
) -> Arc<crate::plugin::workspace::PluginWorkspaceService> {
    let service = Arc::new(
        crate::plugin::workspace::PluginWorkspaceService::for_account_scope(account_scope),
    );
    service.attach_emitter(move |payload| {
        let _ = crate::host::emit(
            crate::ipc::constants::events::PLUGIN_WORKSPACE_ACTION,
            payload,
        );
    });
    service
}
