//! 把宿主侧 manager 的状态变更接到宿主事件接口上（`crate::host`）。
//!
//! 这些 manager 都刻意不依赖具体 `tauri::Runtime`（为了能脱离 Tauri 单测），
//! 于是"往前端推"这件事只能在这里以闭包注入。集中一处是因为漏接一个的症状是
//! "功能全对，界面就是不动"——分散在构造流程里很难看出少了哪一句。
//!
//! 方案 C 第 2 步：改经宿主接口发事件，图形版与纯终端宿主共用。图形版下
//! `host::emit` / `emit_to` 直通 tauri `emit` / `emit_to`（事件名、负载、时机不变）；
//! 纯终端宿主下发给所有窗口的进宿主内总线，只发主窗口的丢弃。

use std::sync::Arc;

use crate::ipc::constants::windows::MAIN;

pub(super) fn attach_host_emitters(
    remote: &Arc<crate::remote::ConnectionManager>,
    plugin_manager: &Arc<crate::plugin::manager::PluginManager>,
) {
    remote.attach_emitter(move |payload| {
        let _ = crate::host::emit(crate::ipc::constants::events::SSH_CONNECTION_STATE, payload);
    });

    // 同事派任务的上级关系快照旧了时，由判定路径请这里后台向 UB 再拉一次。
    crate::commands::team_colleague::install_refresher();

    plugin_manager.attach_lifecycle_emitter(move |payload| {
        let _ = crate::host::emit(
            crate::plugin::generated_protocol::events::PLUGIN_LIFECYCLE_CHANGED,
            payload,
        );
    });

    // Worker 运行状态（#10b）：只发主窗口（载荷带插件 id，不广播），由它转给界面实例；
    // 插件窗口由宿主直接经窗口中继投。
    crate::plugin_worker::lifecycle_notify::attach_sink(move |changes| {
        for change in changes {
            emit_to_main(
                crate::plugin::generated_protocol::events::PLUGIN_WORKER_LIFECYCLE_CHANGED,
                &change,
            );
            #[cfg(feature = "gui")]
            crate::plugin::window::relay_worker::forward(&change);
        }
    });

    // Worker 进度（0.4.5）：只在调用期间产生，已按调用限频。载荷带目标界面实例 id；
    // 主窗口只投这个实例，插件窗口由宿主按实例 id 经窗口中继投，不广播、不补发。
    crate::plugin_worker::progress::attach_sink(move |progress| {
        emit_to_main(
            crate::plugin::generated_protocol::events::PLUGIN_WORKER_PROGRESS,
            &progress,
        );
        #[cfg(feature = "gui")]
        crate::plugin::window::relay_worker::forward_progress(&progress);
    });
}

/// 只发主窗口；宿主上下文未注册时什么都不做（与原先 `emit_to` 失败被忽略一致）。
fn emit_to_main<T: serde::Serialize + Clone>(event: &str, payload: T) {
    if let Ok(host) = crate::host::context() {
        let _ = host.emit_to(MAIN, event, payload);
    }
}
