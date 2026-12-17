//! 核心运行状态的存放与广播。团队版没有本地核心，状态恒为 [`CoreStatus::Unavailable`]。

use super::types::CoreStatus;

/// 当前状态。
pub(crate) fn current() -> CoreStatus {
    #[cfg(feature = "me")]
    {
        store::current()
    }
    #[cfg(not(feature = "me"))]
    {
        CoreStatus::Unavailable
    }
}

#[cfg(all(feature = "me", feature = "gui"))]
pub(super) use store::bind_app;
#[cfg(feature = "me")]
pub(super) use store::{set, subscribe};

#[cfg(feature = "me")]
mod store {
    use std::sync::{Mutex, PoisonError, RwLock};

    #[cfg(feature = "gui")]
    use tauri::{AppHandle, Emitter, Runtime};

    use super::super::types::EVENT_STATUS_CHANGED;
    use super::CoreStatus;

    pub(in crate::me_core) type Broadcast = Box<dyn Fn(&CoreStatus) + Send + Sync>;

    static STATUS: RwLock<CoreStatus> = RwLock::new(CoreStatus::NotStarted);
    /// 状态变化要通知的地方：图形版的全部窗口（[`bind_app`]）、终端桥（`ops::on_status_change`）。
    static BROADCASTS: Mutex<Vec<Broadcast>> = Mutex::new(Vec::new());

    /// 登记一处通知（进程内各登记一次）。
    pub(in crate::me_core) fn subscribe(listener: Broadcast) {
        BROADCASTS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(listener);
    }

    /// 应用启动时登记一次，之后状态变化都广播给全部窗口。
    #[cfg(feature = "gui")]
    pub(in crate::me_core) fn bind_app<R: Runtime>(app: AppHandle<R>) {
        subscribe(Box::new(move |status: &CoreStatus| {
            if let Err(error) = app.emit(EVENT_STATUS_CHANGED, status) {
                tracing::warn!(%error, "me-core: failed to broadcast status");
            }
        }));
    }

    pub(super) fn current() -> CoreStatus {
        STATUS
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// 更新状态；和上一次相同就不广播。
    pub(in crate::me_core) fn set(status: CoreStatus) {
        {
            let mut slot = STATUS.write().unwrap_or_else(PoisonError::into_inner);
            if *slot == status {
                return;
            }
            *slot = status.clone();
        }
        let listeners = BROADCASTS.lock().unwrap_or_else(PoisonError::into_inner);
        for listener in listeners.iter() {
            listener(&status);
        }
    }
}
