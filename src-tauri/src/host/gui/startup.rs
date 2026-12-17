//! 共用启动步骤（`host::startup::spawn_background_services`）里只有图形版做的两步，在原位置调。
//! 句柄取 [`super::install`] 登记的那一份（setup 里早于 `AppState` 初始化登记）。

use super::GUI_APP;

/// 有窗口时登记手机业务帧的窗口处理方（`mobile::business`），必须早于两种宿主共用的
/// `mobile::autostart`：窗口在时业务帧照旧交前端、离线推送照旧由前端触发。
pub(crate) fn register_mobile_window() {
    if GUI_APP.get().is_some() {
        crate::mobile::business::install_window();
    }
}

/// 清掉上个进程留下的更新安装包（见 `update_staging::sweep_on_startup`）。
pub(crate) fn sweep_update_packages() {
    if let Some(app) = GUI_APP.get() {
        crate::update_staging::sweep_on_startup(app);
    }
}
