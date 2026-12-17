//! `app` 领域命令注册（覆盖 `auth`, `window`, `window_threads`, `window_form`, `graphics_capability`, `window_backdrop_wallpaper`, `diagnostics`, `system_metrics`, `app_info`, `qr_code`, `autostart`, `file_open`, `update_release_image`, `update_staging`, `update_exit_install`, `changelog`, `sandbox_network`, `ui_preferences`, `ui_font`, `ui_theme`, `desktop_notification`, `desktop_notification_view`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! app_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::app_identity::auth_get_device_id,
            crate::commands::app_identity::auth_get_active_identity,
            crate::commands::app_identity::auth_get_scope_token,
            crate::commands::app_identity::auth_get_gateway_port,
            #[cfg(not(feature = "me"))]
            crate::commands::auth::auth_save_session,
            #[cfg(not(feature = "me"))]
            crate::commands::auth::auth_load_session,
            #[cfg(not(feature = "me"))]
            crate::commands::auth::auth_clear_session,
            crate::commands::credentials::session_keyring::auth_keyring_prepare,
            #[cfg(not(feature = "me"))]
            crate::commands::auth::auth_set_active_identity,
            #[cfg(not(feature = "me"))]
            crate::commands::auth::auth_apply_active_identity,
            #[cfg(not(feature = "me"))]
            crate::commands::auth::auth_clear_active_identity,
            crate::commands::app_identity::app_relaunch,
            crate::commands::window::window_start_dragging,
            crate::commands::window::window_minimize,
            crate::commands::window::window_toggle_maximize,
            crate::commands::window::window_is_maximized,
            crate::commands::window::window_close,
            crate::commands::window::window_ensure_tray,
            crate::commands::window::window_hide_to_tray,
            crate::commands::window::app_exit,
            crate::commands::tray_exit::window_tray_exit_respond,
            crate::commands::window::window_lock_size,
            crate::commands::window::window_unlock_size,
            crate::commands::window::window_set_backdrop,
            crate::commands::window::window_get_system_theme,
            crate::commands::window_threads::thread_open_in_new_window,
            crate::commands::window_threads::thread_focus_owner_window,
            crate::commands::window_threads::window_threads_sync,
            crate::commands::window_threads::window_thread_owners,
            crate::commands::window_threads::window_boot_thread,
            // window_form.rs：工作区 / 岛形态切换（主窗口变形为置顶小球 / 胶囊）
            crate::commands::window_form::window_set_form,
            crate::commands::window_form::window_set_island_layout,
            crate::commands::window_form::window_set_island_backdrop,
            crate::commands::window_form::window_get_form,
            // graphics_capability.rs：Linux 启动时判定显卡是否可用，低性能则前端锁定低图形模式
            crate::commands::graphics_capability::graphics_capability_probe,
            // window_backdrop_wallpaper.rs：Linux 上取桌面壁纸的模糊小图，给窗口底层垫底（仿 Mica）
            crate::commands::window_backdrop_wallpaper::window_backdrop_wallpaper,
            // native_file_dialog.rs：Linux 文件选择框在 GTK 主线程上建、跟随调用窗口（补录 #14）
            crate::commands::native_file_dialog::native_file_dialog_pick,
            crate::commands::diagnostics::diagnostics_startup_failure_get,
            crate::commands::diagnostics::diagnostics_storage_upgrade_get,
            crate::commands::diagnostics::diagnostics_last_exit_get,
            crate::commands::diagnostics::diagnostics_log_bundle_export,
            crate::commands::diagnostics::diagnostics_renderer_heartbeat,
            crate::commands::diagnostics::diagnostics_data_dir_open,
            crate::commands::diagnostics::diagnostics_ui_prefs_reset,
            crate::commands::system_metrics::plugin_host_service_invoke,
            crate::commands::app_info::app_version_info,
            crate::commands::app_info::app_dev_log,
            crate::commands::app_info::app_frontend_log,
            crate::commands::app_info::app_get_system_locale,
            crate::commands::qr_code::qr_code_render_svg,
            crate::commands::autostart::app_autostart_get,
            crate::commands::autostart::app_autostart_set,
            crate::commands::file_open::app_take_open_requests,
            crate::commands::update_release_image::update_release_image_data_url,
            crate::commands::update_staging::updates_background_download,
            crate::commands::update_staging::updates_staged_get,
            crate::commands::update_staging::updates_staged_install,
            crate::commands::update_staging::updates_check,
            crate::commands::update_staging::updates_package_identity,
            crate::commands::update_exit_install::update_exit_install_set,
            crate::commands::changelog::app_changelog,
            crate::commands::sandbox_network::sandbox_network_status,
            crate::commands::sandbox_network::sandbox_network_configure,
            // sandbox_status.rs：Skill 脚本沙箱的状态报告（只有 Linux 真的去查，别的平台返回「不适用」）
            crate::commands::sandbox_status::sandbox_status_query,
            crate::commands::desktop_notification::desktop_notify,
            crate::commands::desktop_notification::desktop_notify_retract,
            crate::commands::desktop_notification::os_settings::desktop_notify_open_os_settings,
            crate::commands::desktop_notification::policy::notify_policy_get,
            crate::commands::desktop_notification_view::desktop_notify_report_view,
            // ui_pref 域（P1-1 示范域，P1-1b 第 6 步 shim 清理完毕，已无兼容层）
            crate::commands::ui_preferences::ui_pref_get,
            crate::commands::ui_preferences::ui_pref_set,
            crate::commands::ui_preferences::ui_pref_list,
            crate::commands::ui_font::ui_font_import,
            crate::commands::ui_font::ui_font_load,
            // ui_theme 域（0.4.6 用户主题 `.sdt`）
            crate::commands::ui_theme::import::ui_theme_inspect,
            crate::commands::ui_theme::import::ui_theme_import,
            crate::commands::ui_theme::import::ui_theme_import_cancel,
            crate::commands::ui_theme::library::ui_theme_list,
            crate::commands::ui_theme::library::ui_theme_load,
            crate::commands::ui_theme::library::ui_theme_asset_read,
            crate::commands::ui_theme::active::ui_theme_apply,
            crate::commands::ui_theme::active::ui_theme_revert,
            crate::commands::ui_theme::active::ui_theme_reset,
            crate::commands::ui_theme::library::ui_theme_export,
            crate::commands::ui_theme::library::ui_theme_delete,
            crate::commands::ui_theme::window_icon::ui_theme_window_icon_apply,
            crate::commands::ui_theme::login::ui_login_theme_get,
            crate::commands::ui_theme::login::ui_login_theme_asset_read,
            crate::commands::ui_theme::login::ui_login_theme_set,
            crate::commands::ui_theme::login::ui_login_theme_reset,
            crate::commands::ui_theme::login::ui_login_theme_state,
        ] $($rest!),*)
    };
}
