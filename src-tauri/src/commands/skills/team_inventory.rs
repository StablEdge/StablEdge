//! 本机 Skill 增删改后通知团队版把非内置清单对账到 UB（去抖、后台、失败只记日志）。
//!
//! 剥离登记点（`export/me-strip.list` 的 `[registry]`）：被剥的 `enterprise_skills` 只从这里引用。
//! StablEdge Me 不编 `enterprise_skills`，这里是空操作。

pub(crate) fn schedule<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(not(feature = "me"))]
    crate::enterprise_skills::inventory::schedule_event(app);
    #[cfg(feature = "me")]
    let _ = app;
}
