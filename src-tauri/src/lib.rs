// 带 `gui` 的模块整块只进图形版；纯终端宿主（`--no-default-features`）不编它们。
// `agent_browser` 两种构建都编：纯终端宿主走系统 Edge，WebView2 部分在模块内门控。
mod agent_browser;
mod agent_output;
mod ai_runtime;
#[cfg(feature = "gui")]
mod app_lifecycle;
mod asr_client;
// 开机启动两种构建都编（支10b N22：纯终端宿主也有自己的一项）；命令入口 `commands::autostart` 仍只进图形版。
mod autostart;
/// 图形版 `--app-server` 拉起自己时也带开机自启参数（进托盘、不弹主窗口，`main.rs`）。
pub use autostart::constants::AUTOSTART_ARG;
// Linux 窗口垫底的桌面壁纸小图，只有图形版的窗口用。
#[cfg(feature = "gui")]
mod backdrop_wallpaper;
#[cfg_attr(feature = "me", allow(dead_code))]
mod billing_client;
// 品牌显示名只用在窗口标题、托盘与弹框上，纯终端宿主没有这些。
#[cfg(feature = "gui")]
mod brand;
// 纯终端宿主只要生成物里的显示名（关于、诊断包里的产品名，见 sidecar::bin_names），不编覆盖 helper。
#[cfg(not(feature = "gui"))]
#[path = "brand/generated.rs"]
#[allow(dead_code)] // IS_DEFAULT 只给图形版的覆盖 helper 用。
mod brand;
mod channel;
mod cicd;
mod cli;
#[cfg(feature = "gui")]
mod clipboard;
#[cfg(feature = "codegen")]
pub mod codegen;
pub mod codegen_ipc;
mod collab;
mod collab_types;
#[cfg(feature = "gui")]
mod command_registry;
mod commands;
mod confirm_cards;
mod connect_hub;
mod crash;
mod credentials;
mod diag;
mod edit_cache;
// 企业 Skill 只属于团队版：Me 不编这个模块，公开树里也没有它（导出树编译 P0，12-17）。
#[cfg(not(feature = "me"))]
mod enterprise_skills;
mod flavor;
mod focus;
mod folders_core;
mod forge;
mod fs_watch;
mod git_bin;
mod git_ops;
mod git_status;
mod git_worktree;
mod global_worker;
mod governance;
// Linux 显卡可用性判定，只给图形版锁低图形模式用。
#[cfg(feature = "gui")]
mod graphics_capability;
mod host;
#[cfg(feature = "gui")]
mod html_annotation;
mod html_preview;
mod install_source;
pub mod ipc;
mod issues;
mod kb_client;
// 启动参数分类与二次启动转交（图形版单实例、deep-link）。
#[cfg(feature = "gui")]
mod launch_args;
// Linux 包名和安装路径（官方版 / feature me 个人版）。
mod linux_package_layout;
mod mcp;
mod me_core;
mod media_transcribe;
mod media_types;
mod memory_core;
mod mobile;
mod node;
mod notify;
mod observability;
mod office_version;
mod office_worker;
mod package_identity;
mod peer;
mod plugin;
mod plugin_events;
mod plugin_resume;
mod plugin_scheduler;
mod plugin_studio;
mod plugin_worker;
mod process;
mod product;
mod prompt;
mod qr;
mod recall;
mod recent_edits;
mod remote;
mod resource_check;
mod rules_core;
mod runtime;
mod runtime_bin;
mod runtime_path;
mod sac;
mod sandbox_network_core;
mod screen_capture;
// 输入框截图（框选窗口、全局快捷键），只有图形版有；纯终端截屏走 `screen_capture` + `/secure/screenshot`。
#[cfg(feature = "gui")]
mod screenshot;
mod screenshot_encode;
mod security;
mod settings_core;
mod sidecar;
mod sidecar_wake;
#[cfg(feature = "gui")]
mod single_instance;
#[cfg(all(target_os = "linux", feature = "gui"))]
mod single_instance_linux;
mod state;
mod storage;
mod task_engine;
mod task_graph;
mod task_sched;
mod team;
#[cfg_attr(feature = "me", allow(dead_code))]
mod team_core;
// 统一同步 `sync/` 挂在登记点 team_sync 下（Me 不编译）；团队版照旧以 `crate::sync` 引用。
#[cfg(not(feature = "me"))]
use team_sync::sync;
mod team_sync;
mod terminal;
mod theme;
mod thread_access_scope;
mod thread_link;
mod thread_question;
mod thread_safety;
mod tui_bridge;
pub mod uninstall;
#[cfg(feature = "gui")]
mod update_exit_install;
#[cfg(feature = "gui")]
mod update_staging;
mod web_research;
mod workspace_search;

// `main.rs` 在建应用之前就要转进看门进程，只为它露出入口和参数名，`process` 其余内容不对外。
#[cfg(target_os = "linux")]
pub use process::host_watchdog::{run_host_watchdog, HOST_WATCHDOG_ARG};
#[cfg(test)]
mod test_support;

#[cfg(feature = "gui")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    build_app().run(app_lifecycle::on_run_event);
}

/// 图形版程序的入口：命令行第一个参数是 `--tui-self-check <隔离根>` 时按终端版自检宿主起
/// （隔离数据根、无窗口、不走单实例，见 `tui_bridge::self_check`），否则照常起图形版。
/// 自检隔离根不合格时以非零退出码结束。
#[cfg(feature = "gui")]
pub fn run_from_args() {
    if let Some(base) = tui_bridge::self_check::root_from_args(std::env::args_os()) {
        if let Err(code) = tui_bridge::self_check::prepare(&base) {
            std::process::exit(code);
        }
    } else {
        #[cfg(target_os = "linux")]
        exit_without_display();
    }
    run();
}

/// 没有图形显示时（ssh 进来、纯文字控制台）给的说明。终端里不一定能显示中文，只用 ASCII 英文。
#[cfg(all(feature = "gui", target_os = "linux"))]
const NO_DISPLAY_MESSAGE: &str =
    "stabledge: no graphical display (DISPLAY / WAYLAND_DISPLAY is not set). \
Start it from a desktop session, or use the terminal edition: stabledge-tui";
/// 上面那种情况的退出码（原先 GTK 起不来会 panic、退出 101）。
#[cfg(all(feature = "gui", target_os = "linux"))]
const NO_DISPLAY_EXIT_CODE: i32 = 1;

/// 环境里没给 GTK 指任何显示就说明一句、退出，不建应用。只看变量、不去连：变量在而连不上
/// （`ssh -X` 断了之类）仍交给 GTK，免得误拦用得了的显示。自检宿主不走这里。
#[cfg(all(feature = "gui", target_os = "linux"))]
fn exit_without_display() {
    if host::environment::gtk_display_configured() {
        return;
    }
    eprintln!("{NO_DISPLAY_MESSAGE}");
    std::process::exit(NO_DISPLAY_EXIT_CODE);
}

/// 纯终端宿主 `stabledge-host`（方案 C 第 2 步）：不建 tauri 应用，跑到收到退出请求为止，
/// 返回进程退出码（0 正常；75 宿主锁被占、76 数据比本程序新、77 沙箱目录没登记上、1 其余初始化失败）。
/// 命令行第一个参数是 `--tui-self-check <隔离根>` 时按终端版自检宿主起（见 `tui_bridge::self_check`）。
pub fn run_stabledge_host() -> i32 {
    if let Some(base) = tui_bridge::self_check::root_from_args(std::env::args_os()) {
        if let Err(code) = tui_bridge::self_check::prepare(&base) {
            return code;
        }
    } else {
        autostart::detach_console_if_autostarted();
    }
    host::headless::run()
}

/// `stabledge-host --unregister`：卸载时撤掉纯终端宿主登记的通知身份（AUMID 注册表项与开始菜单快捷方式）
/// 与开机自启项（支10b N22），返回进程退出码（0 已撤掉或本就没有；1 有项删不掉，见日志）。两项都会试。
/// 其它平台无事可做，返回 0。
pub fn unregister_stabledge_host() -> i32 {
    let notify = notify::unregister();
    let autostart = autostart::unregister_terminal_host();
    notify.max(autostart)
}

#[cfg(feature = "gui")]
fn build_app() -> tauri::App {
    app_lifecycle::boot();

    let context = tauri::generate_context!();
    // 插件、setup、菜单与窗口事件在 `app_lifecycle::assemble`；这里只追加命令注册。
    // 命令清单按领域分在 `command_registry` 目录下各文件，整体展开为一次 `generate_handler!`。
    app_lifecycle::assemble(&context)
        // 插件窗口（`plugin-window-*`）只能调白名单命令，见 `plugin::window::guard`。
        // 不开放插件的平台上，装插件一类的命令在分发前拒绝，见 `plugin::availability`。
        .invoke_handler(plugin::window::guard::guarded(
            plugin::availability::guarded(command_registry::handler()),
        ))
        .build(context)
        .expect("error while building tauri application")
}
