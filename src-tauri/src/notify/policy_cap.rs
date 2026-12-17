//! 企业给通知内容定的上限（系统通知方案 R9）：管理员在 UB 设 `notify_preview_max`，宿主经同步域
//! `policy` 拉来（`sync::policy_pull`），只放在内存里；换账号、登出时清空（`sync::activation` /
//! `sync_deactivate`）。个人账号不拉 `policy`（UB `/sync` 只收企业 token），永远没有上限。
//!
//! 生效档取用户档和上限里更严的一档（`full` < `source` < `none`），上限为 `full` 等于没有上限。
//! 两种宿主都在 [`super::prefs::current`] 里套上限；图形版前端用命令 `notify_policy_get` 读一次，
//! 再订 [`NOTIFY_POLICY_CHANGED`]（全窗口广播，只在上限变了时发）。

use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use super::prefs::Preview;

/// 上限变了（拉到新值，或换账号、登出清空）。详见 `docs/events.md` §2.75。
pub const NOTIFY_POLICY_CHANGED: &str = "notify_policy_changed";
/// codegen 枚举源（规则同 `ipc::constants::events::ALL`）。
pub const HOST_EVENTS: &[(&str, &str)] = &[("NOTIFY_POLICY_CHANGED", NOTIFY_POLICY_CHANGED)];

/// 通知里最多显示多少内容（线上取值与设置项 `notify.preview` 相同）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum NotifyPreview {
    Full,
    Source,
    /// 只写「StablEdge 有新通知」。
    None,
}

impl From<NotifyPreview> for Preview {
    fn from(cap: NotifyPreview) -> Self {
        match cap {
            NotifyPreview::Full => Preview::Full,
            NotifyPreview::Source => Preview::Source,
            NotifyPreview::None => Preview::Hidden,
        }
    }
}

/// 命令 `notify_policy_get` 的返回值，也是 [`NOTIFY_POLICY_CHANGED`] 的负载。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct NotifyPolicy {
    /// `null` = 没有上限。
    pub preview_max: Option<NotifyPreview>,
}

/// 线上值 → 上限：缺字段或 `null` 没有上限；认不得的值（含非字符串）按最严的 `none`。
#[cfg_attr(feature = "me", allow(dead_code))] // 企业上限由统一同步拉，Me 恒无上限（D12b）
pub(crate) fn parse_wire(raw: Option<&serde_json::Value>) -> Option<NotifyPreview> {
    let value = raw.filter(|value| !value.is_null())?;
    Some(serde_json::from_value(value.clone()).unwrap_or(NotifyPreview::None))
}

/// 用户档套上上限后的生效档。
pub(crate) fn effective(user: Preview, cap: Option<NotifyPreview>) -> Preview {
    cap.map_or(user, |cap| user.max(cap.into()))
}

/// 上限的存放处（全局一份见 [`get`]；测试另建）。
#[derive(Debug, Default)]
pub(crate) struct CapSlot(Mutex<Option<NotifyPreview>>);

impl CapSlot {
    pub(crate) const fn new() -> Self {
        Self(Mutex::new(None))
    }

    fn lock(&self) -> MutexGuard<'_, Option<NotifyPreview>> {
        // 锁内只有赋值；中毒时值仍可用。
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn get(&self) -> NotifyPolicy {
        NotifyPolicy {
            preview_max: *self.lock(),
        }
    }

    /// 写入新上限：`still_current` 在锁内复核拉取时的作用域，已换账号就不写，返回 `Err(())`；
    /// 写了且值变了返回 `Ok(Some(新策略))`，没变返回 `Ok(None)`。
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub(crate) fn set_if(
        &self,
        still_current: impl FnOnce() -> bool,
        cap: Option<NotifyPreview>,
    ) -> Result<Option<NotifyPolicy>, ()> {
        let mut slot = self.lock();
        if !still_current() {
            return Err(());
        }
        Ok(replace(&mut slot, cap))
    }

    /// 清空；原来有上限时返回清空后的策略。
    #[cfg_attr(feature = "me", allow(dead_code))] // 同上
    pub(crate) fn reset(&self) -> Option<NotifyPolicy> {
        replace(&mut self.lock(), None)
    }
}

#[cfg_attr(feature = "me", allow(dead_code))] // 同上
fn replace(slot: &mut Option<NotifyPreview>, cap: Option<NotifyPreview>) -> Option<NotifyPolicy> {
    if *slot == cap {
        return None;
    }
    *slot = cap;
    Some(NotifyPolicy { preview_max: cap })
}

static CAP: CapSlot = CapSlot::new();

/// 当前上限。
pub fn get() -> NotifyPolicy {
    CAP.get()
}

#[cfg_attr(feature = "me", allow(dead_code))] // 同上
fn announce(changed: Option<NotifyPolicy>) {
    let Some(policy) = changed else {
        return;
    };
    tracing::info!(target: super::LOG_TARGET, preview_max = ?policy.preview_max, "notify policy changed");
    if let Err(error) = crate::host::emit(NOTIFY_POLICY_CHANGED, policy) {
        tracing::debug!(%error, "notify policy change not emitted");
    }
}

/// 同步域拉到新上限时调（事件在锁外发）。作用域已换返回 `false`，什么都不写。
#[cfg_attr(feature = "me", allow(dead_code))] // 同上
pub(crate) fn set_if(still_current: impl FnOnce() -> bool, cap: Option<NotifyPreview>) -> bool {
    match CAP.set_if(still_current, cap) {
        Ok(changed) => {
            announce(changed);
            true
        }
        Err(()) => false,
    }
}

/// 换账号、登出时清空。
#[cfg_attr(feature = "me", allow(dead_code))] // 同上
pub(crate) fn reset() {
    announce(CAP.reset());
}

#[cfg(test)]
#[path = "policy_cap_tests.rs"]
mod tests;
