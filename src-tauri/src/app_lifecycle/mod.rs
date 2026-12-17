//! 宿主进程生命周期钩子：冷启动预处理、插件注册、`setup`、窗口 / 运行期事件。
//! 冷启动步骤分「每个进程都跑」与「只有第一实例跑」两张表，见 `startup_steps`。
//!
//! `tauri::generate_handler!` 命令清单不在这里：它是 IPC 分发的单一真相源，
//! 按领域分在 `command_registry`，由 `lib.rs::run` 唯一的 `.invoke_handler` 接入。

// `ime_trace!` 宏必须先于使用它的模块声明。
#[macro_use]
mod ime_trace;
#[cfg(target_os = "linux")]
mod linux_edge_resize;
#[cfg(target_os = "linux")]
mod linux_first_map;
// 界面进程崩溃判定与原生提示框不分平台：Linux 薄层接 WebKitGTK 时直接复用。
mod renderer_crash;
mod renderer_crash_notice;
pub(crate) mod renderer_heartbeat;
#[cfg(windows)]
mod renderer_unresponsive;
mod run_events;
mod setup;
mod startup_steps;
mod webview_focus;
mod webview_ipc_lockdown;
mod webview_menu;
mod webview_position;
mod webview_process_watch;
mod webview_resize_gate;

pub(crate) use run_events::{on_run_event, on_window_event};
pub(crate) use setup::setup_app;

use crate::{commands, crash, single_instance};
use tauri_plugin_window_state::StateFlags;

/// 冷启动前置：日志、panic hook、开发期受控 panic，按此顺序执行（`startup_steps::BOOT_STEPS`）。
///
/// 第二实例要到插件初始化阶段才被单实例插件拒掉，也会把这里跑完，所以这里只做进程级准备；
/// 会话标记与浏览器 profile 冷启动迁移在 `setup_app` 开头，第二实例进不去。
pub(crate) fn boot() {
    startup_steps::run_boot();
}

/// 除命令注册外的 Builder 装配：插件、`setup`、全局菜单事件与窗口事件。
pub(crate) fn assemble(context: &tauri::Context<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    let updater_configured = context
        .config()
        .plugins
        .0
        .get("updater")
        .is_some_and(|config| !config.is_null());

    register_plugins(updater_configured)
        .setup(setup_app)
        // 全局菜单事件：当前唯一来源是内嵌浏览器原生历史弹出菜单
        // （`browser_history_menu`）。非历史 id 在 handler 内被忽略。
        .on_menu_event(|app, event| {
            commands::browser_history_menu::handle_menu_event(app, event.id().as_ref());
        })
        // 工作区窗口（`main` 与运行期新建的窗口）的焦点与系统主题变化。主题转发为
        // `events::SYSTEM_THEME_CHANGED`，供前端 "外观 = 跟随系统" 模式实时刷新（见
        // `commands::window::window_get_system_theme` 顶部注释）；内嵌浏览器标签不参与。
        .on_window_event(on_window_event)
}

/// 按固定顺序注册全部 Tauri 插件（单实例必须最先）。
pub(crate) fn register_plugins(updater_configured: bool) -> tauri::Builder<tauri::Wry> {
    let mut builder = tauri::Builder::default();
    let e2e_multi_instance =
        cfg!(debug_assertions) && std::env::var("STABLEDGE_E2E_FAKE_LLM").as_deref() == Ok("1");
    // 终端版自检用隔离数据根，图形版开着也要能跑，不能被转交给它。
    if !e2e_multi_instance && !crate::tui_bridge::is_self_check() {
        // Linux：第二个进程带的激活凭证要在单实例插件把它结束掉之前写下来，第一个实例叫回窗口时用。
        #[cfg(target_os = "linux")]
        crate::single_instance_linux::stash_activation_token();
        builder = builder
            // P3-4：单实例插件**必须**注册在其它 plugin / setup 之前。
            // 第二实例进程在插件初始化时就被互斥锁拒掉并把 argv/cwd 通过 IPC
            // 投递给第一实例的 callback；callback **不会**触发新一套 setup /
            // AppState::initialize / SidecarManager::start —— 这也正是 P3-4
            // 的核心：进程级单实例，已存在的主窗口由第一实例统一管理。
            // 第二实例此前只跑完 `boot()`，所以会话标记与 profile 迁移放在 setup。
            .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
                let summary = single_instance::redact_second_instance_log(&argv, &cwd);
                tracing::info!(
                    target: single_instance::LOG_TARGET,
                    "second launch detected; {summary}"
                );
                // 已在运行时又被开机启动项拉起（如注销后快速重登）不应弹出窗口。
                // 终端客户端拉起的无窗口实例同理：它只是想找到宿主，宿主已在跑就够了。
                match crate::tui_bridge::second_launch_plan(
                    crate::autostart::logic::is_autostart_launch(&argv),
                    crate::tui_bridge::is_headless_argv(&argv),
                ) {
                    crate::tui_bridge::SecondLaunch::FocusWindow => {
                        single_instance::focus_recent_window(app);
                    }
                    crate::tui_bridge::SecondLaunch::Ignore => {}
                }
                // 参数分三类：文件交 file_open、其它记日志后忽略；插件没认的链接只在 Linux 上补交 deep-link。
                crate::launch_args::forward_second_instance(app, &argv, &cwd);
            }));
    }
    builder = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        // 浏览器标签预览本地 HTML（P8）；handler 自己按 webview label 拒绝非浏览器标签。
        .register_asynchronous_uri_scheme_protocol(
            commands::browser_tab::preview_protocol::PREVIEW_SCHEME,
            commands::browser_tab::preview_protocol::handle,
        )
        // 云盘应用内预览（PDF / 视频 / 音频）按不透明 token 读 cloud-open 缓存；
        // handler 自己按 webview label 拒绝主窗口以外的 webview。
        .register_asynchronous_uri_scheme_protocol(
            commands::file_manager::cloud_open::preview::CLOUD_PREVIEW_SCHEME,
            commands::file_manager::cloud_open::preview::handle,
        );

    // 普通 dev/fork 构建不包含 updater 配置，此时不能注册插件：插件会尝试把
    // `plugins.updater = null` 反序列化为 Config 并让应用在启动阶段 panic。
    // 官方 release 由 release.mjs 注入完整配置后才注册更新插件。
    // npm 装的、纯终端 zip 解压的不走应用内更新（见 `install_source`）：插件也不注册，
    // 界面那边的检查、下载并安装都走不通；宿主后台下载另在 `update_staging::stage` 挡住。
    if updater_configured && crate::install_source::allows_in_app_update() {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    } else {
        tracing::info!("Updater is not configured; updater plugin registration skipped");
    }
    // Linux：无边框工作区窗口自己管四边四角的缩放热区和悬停光标（上游只有 5 像素、不换光标）。
    #[cfg(target_os = "linux")]
    {
        builder = builder.plugin(linux_edge_resize::plugin());
    }

    builder
        // 任务中心 P4：notify 节点 + run 结束系统通知（capabilities 放通
        // `notification:default`）。
        .plugin(tauri_plugin_notification::init())
        // Alt+Tab 切回窗口后把键盘焦点交还给 WebView（多 WebView 模式下 wry 不再代劳）。
        .plugin(webview_focus::plugin())
        // 工作区窗口关掉 WebView2 原生右键菜单（浏览器标签保留）。
        .plugin(webview_menu::plugin())
        // 浏览器子 WebView 关掉 WebMessage / HostObjects（Q140 纵深防御，guard 仍是第一道）。
        .plugin(webview_ipc_lockdown::plugin())
        // 工作区窗口 WebView2 进程异常结束时记退出原因事件；界面进程崩溃先重载一次，
        // 再崩就弹原生提示框（仅 Windows）。
        .plugin(webview_process_watch::plugin())
        // 工作区窗口前端心跳：窗口销毁 / 页面重载时停止计时（心跳本身走 diagnostics 命令）。
        .plugin(renderer_heartbeat::plugin())
        // 仅记忆窗口化尺寸；主窗口每次启动都强制居中，不恢复历史坐标，
        // 同时不恢复 maximized / fullscreen。
        // 登录页会在启动后锁定 960×720；若插件先恢复最大化，再由登录页缩回，
        // 会出现“重启后先最大化再缩小”的可见闪烁。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::SIZE)
                .map_label(commands::window_workspace::window_state_label)
                // 插件窗口位置由 `plugin::window::bounds_store` 按账号自管。
                // 终端版自检不记窗口尺寸。
                .with_filter(|label| {
                    !crate::ipc::constants::windows::is_plugin_window(label)
                        && !crate::tui_bridge::is_self_check()
                })
                .build(),
        )
        // 全局唯一的 Builder.on_page_load 挂点：再次调用会覆盖前一个回调，
        // 以后的页面加载逻辑一律加在这个回调里按 label / event 分发，不要另挂。
        // 目前：主窗口重载时安全弹窗随前端一起消失，插件窗口的「让出置顶」租约随之作废；
        // 主窗口非首次加载记一条「WebView 重新加载」退出原因事件。
        .on_page_load(|webview, payload| {
            use tauri::Manager;
            if webview.label() == crate::ipc::constants::windows::MAIN
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                crate::plugin::window::topmost::reset(webview.app_handle());
                crash::note_main_page_load_started(webview.label());
            }
        })
}
