//! `browser` 领域命令注册（覆盖 `tap_data`, `browser_data_clear`, `agent_browser_settings`, `browser_identity`, `browser_profile`, `browser_credential`, `browser_tab`, `browser_history_menu`, `web_research`）。
//! 新命令追加到列表里同模块的相邻位置；链路说明见 `command_registry/mod.rs`。

macro_rules! browser_commands {
    ([$($acc:tt)*] $next:ident! $(, $rest:ident!)*) => {
        $next!([$($acc)*
            crate::commands::web_research::web_research_prefs_get,
            crate::commands::web_research::web_research_prefs_set,
            crate::commands::tap_data::tap_config_get,
            crate::commands::tap_data::tap_config_save,
            crate::commands::tap_data::browser_history_list,
            crate::commands::tap_data::browser_history_record,
            crate::commands::tap_data::browser_history_clear,
            crate::commands::tap_data::browser_visit_stats_list,
            // browser_data_clear（清除内嵌浏览器缓存 / Cookie；历史记录清除走 tap_data）
            crate::commands::browser_data_clear::browser_data_clear,
            // agent_browser_settings 域（agent 独立浏览器：登录态共享开关 + 引擎状态）
            crate::commands::agent_browser_settings::agent_browser_settings_get,
            crate::commands::agent_browser_settings::agent_browser_settings_set,
            crate::commands::agent_browser_settings::agent_browser_login_choices_clear,
            // browser_identity 域（多身份 Cookie 隔离：默认身份隐式存在，自建身份落 tap.db）
            crate::commands::browser_identity::browser_identity_list,
            crate::commands::browser_identity::browser_identity_create,
            crate::commands::browser_identity::browser_identity_rename,
            crate::commands::browser_identity::browser_identity_delete,
            crate::commands::browser_profile::browser_legacy_profile_status,
            crate::commands::browser_profile::browser_legacy_profile_choose,
            // browser_credential 域（密码保管箱：AES-256-GCM 落库 + 定向自动填充）
            crate::commands::browser_credential::browser_credential_list,
            crate::commands::browser_credential::browser_credential_upsert,
            crate::commands::browser_credential::browser_credential_delete,
            crate::commands::browser_credential::browser_credential_find_for_domain,
            crate::commands::browser_credential::browser_credential_autofill,
            // browser_tab 域（编辑工作区内嵌浏览器标签生命周期；unstable 多
            // WebView 内嵌，错误码 BROWSER_TAB_OP_FAILED）
            crate::commands::browser_tab::browser_tab_create,
            crate::commands::browser_tab::browser_tab_set_bounds,
            crate::commands::browser_tab::browser_tab_set_zoom,
            crate::commands::browser_tab::browser_tab_set_visible,
            crate::commands::browser_tab::browser_tab_capture_preview,
            crate::commands::browser_tab::browser_tab_navigate,
            crate::commands::browser_tab::browser_tab_go_back,
            crate::commands::browser_tab::browser_tab_go_forward,
            crate::commands::browser_tab::browser_tab_set_theme,
            crate::commands::browser_tab::browser_tab_close,
            crate::commands::browser_tab::browser_tab_reconcile,
            crate::commands::browser_tab::browser_tab_open_external,
            crate::commands::browser_tab::browser_tab_open_shared_browser,
            crate::commands::browser_tab::browser_tab_fetch_favicon,
            crate::commands::browser_tab::browser_tab_agent_stop,
            crate::commands::browser_history_menu::browser_history_menu,
        ] $($rest!),*)
    };
}
