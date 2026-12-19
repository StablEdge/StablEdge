//! 两种宿主共用的启动步骤（方案 C 第 2 步第 3 轮）：图形版 `app_lifecycle::setup` 与纯终端宿主
//! [`super::headless`] 调同一份，顺序与行为一致。
//!
//! - [`resource_dirs`] / [`record_resource_report`]：启动期资源检查（P4-5）用的目录与结果登记；
//! - [`spawn_background_services`]：`AppState` 注册之后起依赖它的后台任务。
//!
//! 其中只有图形版做的两步在原位置经 `host::gui::startup` 调：登记手机业务帧的窗口处理方（随后的
//! 手机随行自启两种宿主共用），更新安装包清理（更新安装包只由图形版的更新插件落盘，纯终端宿主的
//! 更新走 `tui_bridge::update_policy`）。

use std::path::PathBuf;

use crate::observability::{self, StartupFailure};
use crate::resource_check::MissingResource;

/// 可执行文件所在目录与随包资源目录（宿主取不到资源目录时退回可执行文件目录）。
pub(crate) fn resource_dirs() -> (PathBuf, PathBuf) {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    let resource_dir = super::context()
        .ok()
        .and_then(|host| host.paths().resource_dir())
        .unwrap_or_else(|| exe_dir.clone());
    (exe_dir, resource_dir)
}

/// 逐条登记资源检查结果：致命缺失记 Fatal，其余记 Warn。有致命缺失时把（最后一条）致命缺失记成
/// 启动失败（进程级真相源，图形版前端据此切失败页）并返回它；没有时返回 `None`。
pub(crate) fn record_resource_report(report: Vec<MissingResource>) -> Option<StartupFailure> {
    let mut fatal: Option<MissingResource> = None;
    for r in report {
        if r.fatal {
            observability::record_structured(
                r.code,
                &r.message,
                observability::DiagnosticTier::Fatal,
                "host.resource_check",
            );
            tracing::error!(
                target: "stabledge::resource_check",
                code = r.code,
                message = %r.message,
                tier = "fatal",
                hint = r.hint,
                "fatal missing resource"
            );
            fatal = Some(r);
        } else {
            observability::record_structured(
                r.code,
                &r.message,
                observability::DiagnosticTier::Warn,
                "host.resource_check",
            );
            tracing::warn!(
                target: "stabledge::resource_check",
                code = r.code,
                message = %r.message,
                tier = "warn",
                hint = r.hint,
                "non-fatal missing resource"
            );
        }
    }
    let r = fatal?;
    let message = format!("{}: {} ({})", r.code, r.message, r.hint);
    let failure = StartupFailure::from_code(r.code, &message);
    observability::record_startup_failure(&failure);
    Some(failure)
}

/// `AppState` 注册之后起依赖它的后台任务（两种宿主同序）。
pub(crate) fn spawn_background_services() {
    // 终端回环桥与渠道回路帧分发：都必须在 `AppState` 已 manage 之后起（任务体第一件事就是
    // `state::<AppState>()`）。Connector 没启动时帧分发只是空等接收端，不占资源。
    crate::tui_bridge::spawn();
    crate::channel::runner::spawn();
    // 空闲对话投递环：只有没有窗口的宿主才真的认领（`host::delivery::host_claims`），图形版空转。
    crate::host::delivery::spawn();
    // 任务双向同步（41-4）与 CLI 来源调度（0.4.7 P5）：只属于团队版，Me 档不起。
    crate::issues::team_platform::spawn();
    // 手机随行：图形版先登记窗口接业务帧；之后两种宿主同一处自启——有已配对的手机才开端口，
    // 它们才能重连（docs/手机随行配对方案.md §4.2），没有窗口时离线推送由宿主触发。
    #[cfg(feature = "gui")]
    super::gui::startup::register_mobile_window();
    crate::mobile::autostart();
    // 对话安全档：载入缓存、清掉已到期的手机放宽、起到期定时器（docs/mode/手机安全档契约.md §10.2）。
    crate::thread_safety::init();
    // 外部任务准入（41-3）：运行时轮询 + 启动补拉；本机没运行时不接单。
    crate::issues::intake::runtime::spawn();
    // 飞书派任务走远端控制渠道：装入站钩子（认领任务群里的 @ 与带前缀的消息，不跑远端对话）。
    let hook = crate::issues::intake::channel_hook::ChannelIntakeHook;
    if !crate::channel::intake_hook::install(Box::new(hook)) {
        tracing::warn!("channel intake hook was already installed");
    }
    // 飞书派任务的离线补拉：连上时补一次，之后周期补拉勾选的任务群（补到的消息经上面的钩子入列）。
    crate::issues::intake::channel_backfill_runtime::spawn();
    // 更新安装包后台下载：清掉上个进程留在缓存目录里的安装包（记录只在内存，旧包已用不上）。
    #[cfg(feature = "gui")]
    super::gui::startup::sweep_update_packages();
    // Linux 上 sidecar、渠道连接器的解包目录：清掉上个宿主进程被强杀时留下的（后台线程，只删没人锁着的）。
    crate::sidecar::unpack_tmp::sweep_on_startup();
    // Skill 沙箱：上次被强杀或恢复失败留下的受保护目录断开继承，后台线程恢复。
    crate::security::sandbox::spawn_detach_recovery();
}
