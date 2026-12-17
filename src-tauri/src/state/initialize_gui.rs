//! 图形版的 `AppState` 入口：[`AppState::initialize`] / [`AppState::initialize_with_config_dir`]
//! 把 tauri `AppHandle` 包成 [`StateHost`]，交给不依赖 tauri 的 `initialize_on`（方案 C 第 2 步）。

use super::state_host::StateHost;
use crate::state::AppState;
use std::path::PathBuf;
use tauri::Manager;

/// 图形版的 `AppState` 持有方：tauri `manage`。
struct GuiStateHost<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
}

impl<R: tauri::Runtime> StateHost for GuiStateHost<R> {
    fn resource_dir(&self) -> Option<PathBuf> {
        self.app.path().resource_dir().ok()
    }

    fn register(&self, state: AppState) {
        self.app.manage(state);
    }

    fn start_after_register(&self) {
        // 任务中心 P4：定时任务调度 tick loop（到期 emit TASK_DUE 交前端
        // 图引擎执行；计时在 Rust，不依赖前端定时器，设计 §7）。
        crate::task_sched::start(self.app.clone());
        // Me 本地模型核心（团队版里什么都不做）。
        crate::me_core::start(&self.app);
        // CI/CD：跟踪项持久化在 `<user_root>/cicd/`，冷启动后接着跟踪未结束的运行。
        crate::cicd::tracker::start();
    }
}

impl AppState {
    /// 在 Tauri `setup` 阶段**同步**完成 state 构造与注册。
    ///
    /// **评审 §1 修正（第二轮）**：原实现是 `async fn` 然后在 `setup` 里
    /// `tauri::async_runtime::spawn(... initialize ... .await)`，导致
    /// `app_handle.manage(state)` 相对于 WebView 启动不是确定性在前。
    /// 极端冷启动下，前端 `App.tsx` 挂载并调用 `sidecar_lifecycle_state` 时
    /// `AppState` 还可能没 manage，命令会抛框架级错误。
    ///
    /// 本函数内部没有任何 `.await`（仅构造数据 + 三个后台任务），因此把
    /// `async fn` 降级为同步 `fn`，改由 `setup` 直接 `?` 调用；Tauri 的
    /// `setup` 返回 `Ok` 前 WebView 不会开始加载页面，这样 manage 一定先于
    /// 前端任何 `invoke`。
    ///
    /// **关键不变量（v4 启动回归修正 + P8-新 收口）**：本函数在 `setup`
    /// 同步回调内执行，调用线程**不保证**处于 Tokio reactor 上下文，
    /// Windows dev 实测直接 `tokio::spawn` 会 `panic: there is no reactor
    /// running`。因此所有后台任务（venv ensure、security server、sidecar
    /// 启动 / 后置初始化）统一走仓库级 spawn 入口
    /// `crate::runtime::spawn_background`（内部是 `tauri::async_runtime::spawn`，
    /// 由 Tauri 托管的 runtime 兜底），**不得**直接写 `tokio::spawn`。
    /// `app_lifecycle::setup::spawn_smoke` 单测从普通线程调 `spawn_background` 守这条
    /// 不变量；若未来有人绕过入口直接 `tokio::spawn(...)`，P8-5 结构门禁
    /// 会以字面量扫描兜底——`setup` 同步化与 spawn 入口是**捆绑**的。
    pub fn initialize<R: tauri::Runtime>(
        app_handle: tauri::AppHandle<R>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        Self::initialize_with_config_dir(app_handle, None)
    }

    /// `initialize` 的可注入目录版本。
    ///
    /// 仅供 `#[cfg(test)]` 的 setup smoke 使用：Windows 上 `dirs::config_dir()`
    /// 直接走系统 API，无法像类 Unix 那样仅通过环境变量隔离到临时目录。为了让
    /// 测试不污染真实 `%AppData%\\StablEdge`，这里允许注入一个临时 `config_dir`
    /// 覆盖值；生产入口始终走 `initialize()`，语义不变。
    #[doc(hidden)]
    pub fn initialize_with_config_dir<R: tauri::Runtime>(
        app_handle: tauri::AppHandle<R>,
        config_dir_override: Option<PathBuf>,
    ) -> Result<(), Box<dyn std::error::Error>> {
        Self::initialize_on(&GuiStateHost { app: app_handle }, config_dir_override)
    }
}
