//! 登录态来源的宿主探测（只进图形版；从 `source.rs` 拆出，`source::resolve` 路径不变）。
//!
//! label、身份目录与默认 Profile 来自 [`crate::state::AppState`] 与内嵌 WebView；纯终端宿主
//! 没有内嵌浏览器，`source::resolve` 直接回「不可用」。

use super::source::{
    select_source, ActiveTab, CookieSource, DefaultProfile, SourceHints, SourceProbe,
};
use std::path::Path;

/// 宿主实现：label、身份目录与默认 Profile 来自 [`crate::state::AppState`]。
pub struct HostProbe;

impl SourceProbe for HostProbe {
    fn tab(&self, tab_id: &str) -> ActiveTab {
        use tauri::Manager;
        let Ok(app) = crate::host::gui::app_handle() else {
            return ActiveTab::None;
        };
        // AppState 还没 manage（启动失败页、存储升级中）时不 panic，当作没有活动标签。
        let Some(state) = app.try_state::<crate::state::AppState>() else {
            return ActiveTab::None;
        };
        let Some(label) = state.browser_tab_label(tab_id) else {
            return ActiveTab::ScopeSwitching;
        };
        if app.get_webview(&label).is_some() {
            ActiveTab::Live(label)
        } else {
            ActiveTab::None
        }
    }

    fn profile_ready(&self, data_dir: &Path) -> bool {
        let Some(state) = crate::host::context().ok().and_then(|ctx| ctx.try_state()) else {
            return false;
        };
        let identities = state.browser_identities_dir();
        data_dir.starts_with(&identities) && data_dir.is_dir()
    }

    fn default_profile(&self) -> DefaultProfile {
        use crate::commands::browser_profile::{codes, ensure_default_profile_ready};
        let Some(state) = crate::host::context().ok().and_then(|ctx| ctx.try_state()) else {
            return DefaultProfile::Failed;
        };
        match ensure_default_profile_ready(&state.config_dir, &state.user_root()) {
            Ok(dir) => DefaultProfile::Ready(dir),
            Err(e) if e.code == codes::MIGRATION_REQUIRED => DefaultProfile::MigrationPending,
            Err(e) => {
                tracing::warn!(target: "stabledge::agent_browser", code = %e.code, "default browser profile unavailable for cookie sync");
                DefaultProfile::Failed
            }
        }
    }
}

/// 按当前宿主状态解析来源（会触发 default 目录的创建，须在阻塞线程调用）。
pub fn resolve(hints: &SourceHints) -> CookieSource {
    super::tab_only::for_platform(select_source(hints, &HostProbe))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::context::{install_for_test, HostContext};
    use crate::host::test_support::{LoopbackEvents, NoPaths, NotReady};
    use std::sync::Arc;

    /// 上下文已注册、`AppState` 还没 manage：探测回「不可用」，不 panic。
    #[test]
    fn probes_degrade_when_state_not_ready() {
        let _guard = install_for_test(HostContext::new(
            Arc::new(LoopbackEvents::default()),
            Arc::new(NoPaths),
            Arc::new(NotReady),
        ));
        assert!(!HostProbe.profile_ready(&std::env::temp_dir()));
        assert_eq!(HostProbe.default_profile(), DefaultProfile::Failed);
    }
}
