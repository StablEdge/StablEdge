//! 插件卸载已不可回退之后的窗口侧清理：常驻名单（无界面与外置窗口两份）和各窗口的位置记忆。
//!
//! 由 `plugin_uninstall` 在墓碑行与 Skill 同步成功后调用；名单移除的纯判定在 [`super::resident`]。

use super::main_window::record_windows;
use super::resident::remove_plugin_id;
use crate::plugin::registry::PluginRecord;
use crate::state::AppState;

/// 卸载已不可回退之后调用：把插件移出常驻名单、删掉它各窗口的位置记忆。不清的话名单会一直
/// 挂着已卸载的 id，重装时也会沿用旧的常驻设置和旧位置。失败只记日志：插件已经卸掉，残留的
/// 设置不该让卸载报错或回滚。
pub(crate) async fn forget_uninstalled(state: &AppState, record: &PluginRecord) {
    let plugin_id = record.plugin_id.as_str();
    remove_from_resident_lists(state, plugin_id).await;
    let window_ids: Vec<&str> = record_windows(record)
        .iter()
        .map(|window| window.id.as_str())
        .collect();
    if let Err(error) = super::bounds_store::forget(&state.user_root(), plugin_id, &window_ids) {
        tracing::warn!(
            plugin_id,
            code = %error.code,
            "plugin window bounds not cleared after uninstall"
        );
    }
}

/// 写法同 `plugin_resident_set`：持写锁改内存、落盘，落盘失败把内存恢复成原值，免得内存与库不一致。
/// 两份名单都移除：无界面名单的语义是「每轮签给 Agent」，留着已卸载的 id 没有意义。
async fn remove_from_resident_lists(state: &AppState, plugin_id: &str) {
    let mut guard = state.user_config.write().await;
    let config = &mut *guard;
    let previous = (
        config.resident_plugin_ids.clone(),
        config.resident_window_plugin_ids.clone(),
    );
    // 两次移除都要执行，不能用 `||` 短路。
    let agent_changed = remove_plugin_id(&mut config.resident_plugin_ids, plugin_id);
    let window_changed = remove_plugin_id(&mut config.resident_window_plugin_ids, plugin_id);
    if !agent_changed && !window_changed {
        return;
    }
    if let Err(error) = config.save(&state.user_root()) {
        (
            config.resident_plugin_ids,
            config.resident_window_plugin_ids,
        ) = previous;
        tracing::warn!(plugin_id, %error, "failed to clear resident plugin after uninstall");
    }
}
