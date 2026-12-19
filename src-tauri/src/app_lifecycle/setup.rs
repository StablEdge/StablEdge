//! `tauri::Builder::setup` 钩子：会话标记与浏览器 profile 冷启动迁移、主窗口揭示、托盘、
//! 资源检查、`AppState` 初始化与 deep-link / 渠道回路接线。只有第一实例会进到这里
//! （e2e 多实例模式不注册单实例插件，每个进程都进来）。

use crate::state::AppState;
use crate::{commands, ipc, observability, resource_check};
use tauri::Manager;
use tauri_plugin_deep_link::DeepLinkExt;

pub(crate) fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // 纯终端宿主拿着宿主锁：开会话之前就让位（说明框 + 75 退出），见 `host::gui::lock_gate`。
    if crate::host::gui::yield_to_terminal_host(app.handle()) {
        return Ok(());
    }
    // 第二实例在插件初始化阶段就被拒掉、进不了 setup，所以会话标记与 profile 冷启动迁移
    // 放在这里第一件事，早于下面的资源检查与 AppState 初始化（理由见 `startup_steps`）。
    super::startup_steps::run_setup_prelude();
    // 宿主接入（上下文 → 宿主锁）在会话标记之后、沙箱登记之前；锁被别的宿主拿着时让位，
    // 不再往下走（见 `attach_at_startup`）。
    if !crate::host::gui::attach_at_startup(app.handle()) {
        return Ok(());
    }
    crate::plugin::window::install(app.handle());
    crate::security::sandbox::register_startup_dirs_from_host();
    // 取 `Window` 而非 `WebviewWindow`：见 `commands::window_form::injection_guard`。
    if let Some(main_window) = app.get_window(ipc::constants::windows::MAIN) {
        commands::window_workspace::apply_app_icon(&main_window);
        crate::brand::apply_window_title(&main_window);
        // 初次套系统级毛玻璃：按系统主题（window.theme）减少首帧闪烁；
        // 前端 ThemeBridge 就绪后会按 App 主题精确同步（见 docs/窗口磨砂背景方案.md）。
        let dark = matches!(main_window.theme(), Ok(tauri::Theme::Dark));
        let _ = commands::window::apply_window_backdrop(&main_window, dark);
        // 配置中先保持隐藏：毛玻璃就绪并完成居中后再显示，避免原生窗口
        // 先在 (0, 0) 闪现或卡住。启动流程不消费历史窗口坐标。
        if let Err(error) = main_window.center() {
            tracing::warn!(%error, "failed to center main window before reveal");
        }
        // 开机启动拉起时保持隐藏、只驻留托盘；托盘点击或再次启动
        // （single-instance 回调）时由 `reveal_workspace_windows` /
        // `focus_recent_window` 显示。
        if crate::autostart::launched_by_autostart() || crate::tui_bridge::headless_requested() {
            tracing::info!("launched by autostart or headless; main window stays in tray");
        } else if let Err(error) = main_window.show() {
            tracing::warn!(%error, "failed to reveal centered main window");
        }
    }
    // Windows/Linux：常驻托盘，进程启动即挂上（登录前 / 启动失败页均可右键退出）；
    // 前端壳层稍后按 UI 语言刷新菜单文案，绝不移除图标。
    // macOS：菜单栏托盘由 `window_macos_ensure_tray`（前端 `useMacOSMenubarTray`）
    // 单独负责，不在此安装通用 `main-tray`，避免菜单栏出现重复图标。
    #[cfg(not(target_os = "macos"))]
    commands::window::install_resident_tray(app.handle());
    // macOS 合盖继续工作（保护清单 §47）：按本机设置连后台助手、定时报平安；其它平台 no-op。
    crate::lid_awake::start(app.handle());
    // macOS 开机启动从旧式 LaunchAgent 迁到 SMAppService 登录项（保护清单 §48）；其它平台 no-op。
    #[cfg(target_os = "macos")]
    std::thread::spawn(crate::autostart::migrate_legacy_login_item);
    // macOS：WebKit 交给主线程的回包 / 图层提交偶发叫不醒主线程，后台定时补唤醒（保护清单 §77）。
    #[cfg(target_os = "macos")]
    crate::macos_runloop_pump::start();
    // 上次专注时崩溃、壁纸还是纯色：按备份换回。换壁纸会广播设置变更，不挡启动。
    std::thread::spawn(crate::focus::wallpaper::restore_now);
    // **P4-5：启动期资源存在性检查。** 必须发生在 `AppState::initialize`
    // 之前——后者会立刻派生 `start_sidecar_runtime` 等任务，资源缺失时早一步给出
    // "明确的 setup 失败"，比让 sidecar 后续 spawn 失败再退化要清晰得多。
    //
    // 致命缺失（fatal=true）直接 `Err` 中止 setup → tauri::Builder
    // 把它转成启动期错误，crash hook 可见。非致命（如 dev 工作树
    // 缺 bundled python/node）只记 warning，让 `shell_execute` 的
    // 系统 PATH fallback（见 `runtime_bin`）正常路径接管。
    //
    // 目录与结果登记和纯终端宿主共用（`host::startup`）；主题外壳旧 DLL 清理只在图形版。
    {
        let (exe_dir, resource_dir) = crate::host::startup::resource_dirs();
        crate::theme::shell_leftover::sweep_retired_dll(&resource_dir);
        let report = resource_check::verify_critical_resources(&exe_dir, &resource_dir);
        if crate::host::startup::record_resource_report(report).is_some() {
            // **P5 评审深修**：不在此处尝试用 `eval` 注入 HTML 引导页——
            // setup 阶段 WebView 尚未稳定加载，eval 与正常前端导航存在
            // 时序竞争。这里仅把失败状态写入进程级真相源，让 setup 正常
            // 返回 Ok(())；前端在 `App.tsx` 第一次渲染前同步查询
            // `diagnostics_startup_failure_get`，命中即切换到 React 失败页。
            return Ok(());
        }
    }

    let app_handle = app.handle().clone();
    // 有库要做数据转换（备份 + 改写，大库要数秒）时不能占着主线程：窗口会"未响应"。
    // 改在后台线程初始化，WebView 先加载升级页轮询 `diagnostics_storage_upgrade_get`，
    // 直到 `upgrade_progress::finish` 才放行任何依赖 AppState 的调用。
    // 0.3.7～0.4.3 用户升级必经此路（user.db v48 → 跨过数据转换版本），顺带清掉旧 sidecar 的遗留日志。
    if crate::state::storage_upgrade_pending() {
        crate::storage::db::upgrade_progress::begin();
        let worker_handle = app_handle.clone();
        let spawned = std::thread::Builder::new()
            .name("storage-upgrade".into())
            .spawn(move || upgrade_and_wire(&worker_handle));
        // 起线程失败（资源耗尽）不把 Err 交给 Tauri（它会 panic "Failed to setup app"），
        // 退回在主线程上做：窗口会卡几秒，但能正常启动。
        if let Err(error) = spawned {
            tracing::error!(%error, "storage-upgrade thread spawn failed; upgrading inline");
            upgrade_and_wire(&app_handle);
        }
        return Ok(());
    }
    initialize_and_wire(&app_handle);
    Ok(())
}

/// 数据升级启动：清旧日志 → 初始化 → 放行升级页。
fn upgrade_and_wire(app_handle: &tauri::AppHandle) {
    crate::storage::legacy_debug_log::clean_during_upgrade();
    initialize_and_wire(app_handle);
    crate::storage::db::upgrade_progress::finish();
}

/// 注册 `AppState` 并接上依赖它的事件回路。
///
/// **评审 §1 修正（第二轮）**：常规启动在 `setup` 里同步调用本函数，
/// `app_handle.manage(state)` 先于 WebView 加载，前端任何 `invoke` 都能拿到
/// 已注册的 `AppState`；数据升级启动改由升级页挡住前端，见 `setup_app`。
/// 真正耗时的工作仍在 `initialize` 内部的 `tauri::async_runtime::spawn` 里异步跑。
fn initialize_and_wire(app_handle: &tauri::AppHandle) {
    if let Err(e) = AppState::initialize(app_handle.clone()) {
        let message = e.to_string();
        tracing::error!("Failed to initialize AppState: {}", message);
        let failure = observability::classify_startup_error(&message);
        observability::record_startup_failure(&failure);
        // 失败信息走 OnceLock，由前端命令拉取后渲染失败页。依赖 AppState 的命令
        // 仍会因为 `State<AppState>` 缺失返回 Tauri 内置错误，前端检测到
        // startup failure 后会避免发起这些 invoke。
        return;
    }
    tracing::info!("AppState initialized successfully");
    crate::storage::db::upgrade_progress::report(
        crate::storage::db::upgrade_progress::StorageUpgradePhase::Starting,
        0,
        0,
    );
    // deep-link 收口到宿主（方案 C O1）：插件 OAuth 的 custom_scheme 回调。
    app_handle.deep_link().on_open_url(|event| {
        for url in event.urls() {
            crate::host::on_deep_link(url.as_str());
        }
    });
    // 依赖 `AppState` 的后台任务：与纯终端宿主共用同一份（顺序与各步说明见 `host::startup`）。
    crate::host::startup::spawn_background_services();
}

#[cfg(all(test, not(target_os = "windows")))]
mod setup_smoke {
    //! P8-新：setup 启动 smoke（**形态保留，Windows 运行被上游阻塞**）。
    //!
    //! 背景见 `docs/执行记录.md` 里的 P1-2 v4：`setup` 同步调用
    //! `AppState::initialize` 后，如果内部后台任务误用裸 `tokio::spawn`，
    //! Windows 冷启动会直接 panic：`there is no reactor running`。
    //!
    //! 这里**想**做的事：用 mock app 拿到真 `AppHandle`，再在一个普通
    //! 线程里调用 `initialize_with_config_dir`，人为复现"不在 Tokio
    //! runtime 上下文"这一事故前提。
    //!
    //! **当前运行状态**：Windows 下 `tauri::test::mock_builder()` /
    //! `mock_app()` 产物在 `cargo test` 阶段以 `STATUS_ENTRYPOINT_NOT_FOUND`
    //! (`0xc0000139`) 退出——属于 Tauri 上游在 Windows 上的已知缺陷，
    //! 不属于本仓库回归。为了在缺陷修复前仍守住 v4 不变量，setup 阶段
    //! 后台任务的 spawn 入口已被抽成仓库级唯一入口
    //! `crate::runtime::spawn_background`，并由下面的 `spawn_smoke` 模块
    //! 做不依赖 `tauri::test` 的、Windows 上**当前可跑**的回归保护。
    //! 本模块作为"理想形态"保留，待上游修复后去掉 `#[ignore]` 即可
    //! 恢复使用。详见 `docs/改造切片清单.md` / `docs/执行记录.md`
    //! P8-新 条目。

    use super::*;
    use crate::state::SidecarLifecycle;
    use tauri::test::{mock_builder, mock_context, noop_assets};
    use tempfile::tempdir;

    #[test]
    #[ignore = "Tauri upstream: mock_builder on Windows exits with STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139); covered by spawn_smoke instead"]
    fn initialize_from_plain_thread_registers_state_without_panic() {
        let app = mock_builder()
            .build(mock_context(noop_assets()))
            .expect("mock app should build");
        let app_handle = app.handle().clone();

        let config_dir = tempdir().expect("tempdir").path().join("StablEdge");

        let init_result = std::thread::spawn(move || {
            AppState::initialize_with_config_dir(app_handle, Some(config_dir))
                .map_err(|e| e.to_string())
        })
        .join()
        .expect("initialize thread should not panic");

        init_result.expect("initialize should succeed from a plain thread");

        let state = app.state::<AppState>();
        let lifecycle =
            crate::runtime::block_on(async { state.sidecar_lifecycle.read().await.clone() });

        assert!(
            matches!(
                lifecycle,
                SidecarLifecycle::Unknown
                    | SidecarLifecycle::Failed { .. }
                    | SidecarLifecycle::Ready { .. }
                    | SidecarLifecycle::Restarting { .. }
            ),
            "lifecycle snapshot should be readable after setup smoke"
        );
    }
}

#[cfg(test)]
mod spawn_smoke {
    //! P8-新（Windows 可执行路径）：后台任务 spawn 入口回归保护。
    //!
    //! 直接守住 v4 不变量的**最小、确定可跑**测试：不依赖 `tauri::test`、
    //! 不构造 Tauri App，只从一个**普通 `std::thread::spawn` 线程**
    //! （非 Tokio runtime 上下文）里调仓库级 spawn 入口
    //! `crate::runtime::spawn_background`——如果有人把它内部实现从
    //! `tauri::async_runtime::spawn` 改回裸 `tokio::spawn`，这条测试
    //! 会立即 panic（就是 v4 冷启动的精确失败模式）。
    //!
    //! state/mod.rs 里的三处 setup 派生 spawn 统一走 `spawn_background`;
    //! 加上这条测试和 P8-5 结构门禁（后续切片扫描字面量 `tokio::spawn`），
    //! 形成"单点封装 + 动态回归 + 静态门禁"三重兜底。

    use crate::runtime::spawn_background;

    #[test]
    fn spawn_background_runs_from_plain_thread_without_panic() {
        std::thread::spawn(|| {
            let _handle = spawn_background(async {});
        })
        .join()
        .expect("spawn_background must not panic from a non-Tokio thread");
    }
}
