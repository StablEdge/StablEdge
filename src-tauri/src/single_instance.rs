//! P3-4 宿主单实例语义。
//!
//! 本模块只负责"第二实例被插件杀掉之后，第一实例如何反应"两件事：
//!
//! 1. [`focus_recent_window`]：在第一实例里把最近聚焦的工作区窗口（缺省主窗口）
//!    show + unminimize + set_focus，让用户感受到"第二次启动 = 唤醒已有窗口"
//!    的桌面惯例。
//! 2. [`redact_second_instance_log`]：把第二实例传过来的 `argv` / `cwd`
//!    走 [`crate::security::redaction::redact_sensitive`] 脱敏后拼成单行
//!    日志摘要。当前没有任何业务命令通过 argv 注入凭据，但 P2-5 的 redaction
//!    入口本来就是"任何要落日志的可观测字段都先过一道"，把这层兜底建在
//!    callback 里以后接入深链 / OAuth callback 时不需要额外审 PII 流向。
//!
//! ## 与启动链的关系
//!
//! `tauri-plugin-single-instance` 的 callback 在第一实例的进程里被调用，
//! 此时 `AppState::initialize` / Security Gateway / SidecarManager 都已经在
//! 运行（第一次启动时配置好的），第二实例已经被插件杀掉。callback 内部
//! **绝对不要**再触发 state 初始化、keyring 读写、sidecar spawn ——
//! 否则会破坏 P3 总目标里"第二次启动不创建第二套 keyring/session/sidecar"
//! 的不变量。
//!
//! 反过来说，本模块 **故意不持有** `AppState`：它只是个聚焦动作，单实例
//! callback 的行为应当独立于 sidecar lifecycle / keyring 是否已经就绪。
//!
//! ## 测试边界
//!
//! Tauri 在 Windows 上 `tauri::test::mock_builder` / `mock_app` 受
//! `STATUS_ENTRYPOINT_NOT_FOUND` 上游缺陷影响（同 `app_lifecycle::setup::setup_smoke`），
//! 因此真正的"两个进程"行为只能靠手工 / E2E 验收。这里只覆盖：
//!
//! - 日志脱敏：argv / cwd 内出现凭据形态时不漏到 `tracing::info!` 输出；
//! - 聚焦目标锁值：`focus_recent_window` 只能经 `last_focused_workspace_window`
//!   取工作区窗口，不能悄悄聚焦到浏览器子视图等非工作区窗口。

use crate::commands::window_workspace::last_focused_workspace_window;
use crate::security::redaction::redact_sensitive;
use tauri::{AppHandle, Runtime};

/// 单实例 callback 在 `tracing` 日志里使用的固定 target。
///
/// 抽常量是为了：
/// 1. `tracing` filter 可以单独把这条 target 调成 debug 用于排错；
/// 2. 后续追加日志（例如失败时打 warn）能保持 target 一致。
pub const LOG_TARGET: &str = "stabledge::single_instance";

/// 把第二实例传过来的 argv / cwd 脱敏后拼成单行日志摘要。
///
/// 行为：
/// - argv 全部参与（含 argv[0] 程序自身路径），用空格连接；
/// - argv 与 cwd 各自独立走 [`redact_sensitive`]——key=value / Bearer xxx /
///   `?access_token=xxx` / 邮箱 / `sk-xxx` 等敏感片段全部替换为 `[REDACTED]`；
/// - 输出形式 `argv=[...] cwd=...`，方便 `grep` / `rg` 抓取。
///
/// 取舍：argv[0] 不剥离。Windows 装机路径 + 程序名是安装态自检的有用信号，
/// 也可能命中"我在哪个安装目录运行的第二实例"这类用户问题；它本身不属于
/// P2-5 redaction 关心的凭据形态。
pub fn redact_second_instance_log(argv: &[String], cwd: &str) -> String {
    let joined = argv.join(" ");
    let argv_redacted = redact_sensitive(joined);
    let cwd_redacted = redact_sensitive(cwd);
    format!("argv=[{argv_redacted}] cwd={cwd_redacted}")
}

/// 把第一实例里**最近聚焦的工作区窗口**恢复到前台（多窗口下不再固定是主窗口，
/// 找不到时回退主窗口，见 [`last_focused_workspace_window`]）。
///
/// 顺序：unminimize（仅当当前已最小化）→ show → set_focus。每一步失败只
/// 打 `tracing::warn!`，不向上抛错——单实例 callback 的契约是"尽力把焦点
/// 拉回窗口"，不应该因为局部失败把整个第一实例搅崩；用户要么会看到窗口
/// 被唤醒，要么从托盘 / 任务栏自己点出来。
///
/// Linux 上这三步对最小化的窗口不起作用（tao 的最小化标记、Wayland 的激活限制），
/// 换成 `single_instance_linux::raise`，理由见那个文件头。
pub fn focus_recent_window<R: Runtime>(app: &AppHandle<R>) {
    // 岛形态：用户点的是任务栏固定图标 / 开始菜单，期望岛弹出来，而不是聚焦一颗本来就在的小球。
    if crate::commands::window_form::reveal_island(app) {
        return;
    }
    let Some(window) = last_focused_workspace_window(app) else {
        tracing::warn!(
            target: LOG_TARGET,
            "no workspace window found; skipping focus on second instance",
        );
        return;
    };
    let label = window.label().to_owned();
    #[cfg(target_os = "linux")]
    crate::single_instance_linux::raise(&window, &label);
    #[cfg(not(target_os = "linux"))]
    raise(&window, &label);
}

/// Windows / macOS：取消最小化、显示、聚焦。
#[cfg(not(target_os = "linux"))]
fn raise<R: Runtime>(window: &tauri::Window<R>, label: &str) {
    if matches!(window.is_minimized(), Ok(true)) {
        if let Err(e) = window.unminimize() {
            tracing::warn!(
                target: LOG_TARGET,
                label,
                error = %e,
                "unminimize failed",
            );
        }
    }

    if let Err(e) = window.show() {
        tracing::warn!(
            target: LOG_TARGET,
            label,
            error = %e,
            "show failed",
        );
    }

    if let Err(e) = window.set_focus() {
        tracing::warn!(
            target: LOG_TARGET,
            label,
            error = %e,
            "set_focus failed",
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::constants::windows as win_labels;

    #[test]
    fn redact_strips_bearer_and_query_credentials() {
        let argv = vec![
            "C:\\Program Files\\StablEdge\\StablEdge.exe".to_string(),
            "stabledge://open?access_token=secret-abc".to_string(),
            "--header=Authorization: Bearer abc.def.ghi".to_string(),
        ];
        let cwd = "C:\\Users\\bob";

        let out = redact_second_instance_log(&argv, cwd);

        assert!(!out.contains("secret-abc"));
        assert!(!out.contains("abc.def.ghi"));
        assert!(out.contains("access_token=[REDACTED]"));
        assert!(out.contains("Bearer [REDACTED]"));
    }

    #[test]
    fn redact_strips_key_value_and_raw_api_keys() {
        let argv = vec![
            "stabledge.exe".to_string(),
            "--api_key=sk-1234567890abcdefghijklmnop".to_string(),
            "--token=secret-rotation-value".to_string(),
        ];
        let cwd = "C:\\work\\token=skip-me";

        let out = redact_second_instance_log(&argv, cwd);

        assert!(!out.contains("sk-1234567890abcdefghijklmnop"));
        assert!(!out.contains("secret-rotation-value"));
        assert!(!out.contains("skip-me"));
        assert!(out.contains("api_key=[REDACTED]"));
        assert!(out.contains("token=[REDACTED]"));
    }

    #[test]
    fn redact_strips_email_addresses() {
        let argv = vec![
            "stabledge".to_string(),
            "--user=alice@example.com".to_string(),
        ];
        let out = redact_second_instance_log(&argv, "/home/alice");
        assert!(!out.contains("alice@example.com"));
        assert!(out.contains("[EMAIL_REDACTED]"));
    }

    #[test]
    fn redact_keeps_program_path_segment_visible() {
        // argv[0] 是程序路径，本身不属于凭据形态，应保留以便诊断"是从哪个安装
        // 目录拉起的第二实例"——配套契约见函数级文档。
        let argv = vec!["C:\\Program Files\\StablEdge\\StablEdge.exe".to_string()];
        let out = redact_second_instance_log(&argv, "/home/user");
        assert!(out.contains("StablEdge.exe"));
    }

    #[test]
    fn redact_handles_empty_argv() {
        let out = redact_second_instance_log(&[], "/tmp");
        assert!(out.starts_with("argv=[] cwd=/tmp"));
    }

    /// 锁值：`app_lifecycle::register_plugins` 里单实例 callback 闭包**仅**调用本模块对外暴露的两个
    /// 入口与 `launch_args::forward_second_instance`（参数分类：插件包 / 主题包打开请求入队 + 通知，
    /// Linux 上另把插件没认的链接补交 deep-link 插件），不得触发任何
    /// sidecar / AppState / keyring 副作用。
    ///
    /// 这是 P3-4 "第二次启动 ≠ 第二套 sidecar/state" 不变量的静态门禁：
    /// `tauri-plugin-single-instance` 的 callback 在第一实例进程里被调用，
    /// 此时 `AppState::initialize` / Security Gateway / SidecarManager 已
    /// 经在跑——任何 init 路径调用都会重复初始化、抢占已有端口、把 keyring
    /// 二次解锁。
    ///
    /// 扫描方式：
    /// 1. 读取 `app_lifecycle/mod.rs`；
    /// 2. 定位 `tauri_plugin_single_instance::init(` 之后到该 plugin 链
    ///    `}))` 闭合之间的 callback body 字节区段；
    /// 3. 在该区段里禁止出现下列字面量：
    ///    - `AppState::initialize` / `AppState::new` （重复 state 初始化）
    ///    - `SidecarManager` / `start_sidecar_runtime` （二次 spawn sidecar）
    ///    - `keyring`（第二实例不应再触碰系统钥匙串）
    ///    - `.close(`（防止误关已存在的窗口）
    ///
    /// 真正的"双进程行为"（第二实例确实被插件杀掉、第一实例只保留一组
    /// host+sidecar）只能靠手工 / E2E 验收，因为 `tauri::test` 在 Windows
    /// 上 `STATUS_ENTRYPOINT_NOT_FOUND` 阻塞、且 mock app 无法模拟两个真
    /// 实操作系统进程之间的互斥锁。
    #[test]
    fn single_instance_callback_has_no_sidecar_or_state_side_effects() {
        let lib_src = include_str!("app_lifecycle/mod.rs");
        let init_marker = "tauri_plugin_single_instance::init(";
        let init_at = lib_src
            .find(init_marker)
            .expect("app_lifecycle/mod.rs must register tauri_plugin_single_instance::init");

        // 从 init( 之后开始扫描，按括号深度找到 callback 这层 init() 调用
        // 自身的闭合 `)`。Tauri 的 plugin 链是 `.plugin(init(|...| {...}))`，
        // 因此从 `init(` 的 `(` 起平衡到 depth 0 即获得整个 callback 调用范围。
        let after_open = init_at + init_marker.len();
        let bytes = lib_src.as_bytes();
        let mut depth: usize = 1;
        let mut i = after_open;
        while i < bytes.len() && depth > 0 {
            match bytes[i] {
                b'(' => depth += 1,
                b')' => depth -= 1,
                _ => {}
            }
            i += 1;
        }
        assert!(
            depth == 0,
            "tauri_plugin_single_instance::init( ) is not balanced"
        );
        let callback_region = &lib_src[after_open..i];

        for forbidden in [
            "AppState::initialize",
            "AppState::new",
            "SidecarManager",
            "start_sidecar_runtime",
            "keyring",
            ".close(",
        ] {
            assert!(
                !callback_region.contains(forbidden),
                "single-instance callback must not contain `{forbidden}`; \
                 second instance must reuse the first instance's host/sidecar/keyring \
                 and never touch existing sub-windows"
            );
        }
    }

    /// 锁值：单实例 callback 只能聚焦工作区窗口（经
    /// [`last_focused_workspace_window`] 取得），不能误把焦点绑到浏览器子视图等
    /// 非工作区窗口。
    ///
    /// 扫描范围：本文件 `#[cfg(test)]` 之前的生产区域；测试模块的 source
    /// 自然包含负面断言里出现的字面量，必须截断后再扫描，否则会自命中。
    #[test]
    fn focus_target_is_a_workspace_window() {
        assert_eq!(win_labels::MAIN, "main");

        let full = include_str!("single_instance.rs");
        let production = full
            .split_once("#[cfg(test)]")
            .map(|(prod, _)| prod)
            .unwrap_or(full);

        assert!(
            production.contains("last_focused_workspace_window(app)"),
            "focus_recent_window must resolve its target via last_focused_workspace_window"
        );
    }
}
