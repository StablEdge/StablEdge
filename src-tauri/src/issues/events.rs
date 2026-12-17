//! 任务变更与投递变更的宿主事件，全窗口广播。
//! 发事件前先让执行封顶的短缓存失效（[`super::exec_cap_cache`]）：调用方都在写库提交之后发，
//! 没有窗口（启动早期、测试）发不出事件时也照样失效。

use crate::ipc::constants::events::{ISSUE_CHANGED, ISSUE_DELIVERY_CHANGED};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct IssueChangedPayload {
    pub issue_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct IssueDeliveryChangedPayload {
    pub thread_id: String,
}

pub fn changed(issue_id: &str) {
    super::exec_cap_cache::invalidate(super::exec_cap_cache::INVALIDATE_ISSUE_CHANGED);
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = IssueChangedPayload {
        issue_id: issue_id.to_owned(),
    };
    if let Err(error) = app.emit(ISSUE_CHANGED, payload) {
        tracing::warn!(%error, issue_id, "emit issue_changed failed");
    }
}

pub fn changed_many(ids: &[String]) {
    for id in ids {
        changed(id);
    }
}

pub fn delivery(thread_id: &str) {
    super::exec_cap_cache::invalidate(super::exec_cap_cache::INVALIDATE_DELIVERY_CHANGED);
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = IssueDeliveryChangedPayload {
        thread_id: thread_id.to_owned(),
    };
    if let Err(error) = app.emit(ISSUE_DELIVERY_CHANGED, payload) {
        tracing::warn!(%error, thread_id, "emit issue_delivery_changed failed");
    }
}
