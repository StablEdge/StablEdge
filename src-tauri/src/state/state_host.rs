//! `AppState` 由谁持有（方案 C 第 2 步）。
//!
//! `AppState::initialize_on` 只认这个接口，不碰 tauri：
//!
//! - 图形版（`initialize_gui.rs`）：交给 tauri `manage`，注册后起任务中心调度器（含对话定时）
//!   与 CI/CD 跟踪；
//! - 纯终端宿主（`host::headless`）：放进进程级 `OnceLock`，注册后起对话定时与 CI/CD 跟踪
//!   （任务中心调度器只给工作区窗口发事件，终端宿主不起）。

use crate::state::AppState;
use std::path::PathBuf;

pub trait StateHost {
    /// 随包资源目录（含 bundled `python/` `node/` `git/`）；取不到时调用方退回配置目录。
    fn resource_dir(&self) -> Option<PathBuf>;
    /// 注册 `AppState`。之后经 `crate::host::app_state()` 能取到它。
    fn register(&self, state: AppState);
    /// 注册之后紧接着调一次：起依赖 `AppState` 的宿主后台任务（在插件调度器之前）。
    fn start_after_register(&self);
}
