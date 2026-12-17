//! 同事派任务映射的测试数据：不经 UB 的 share，两种形态都编（StablEdge Me 也用它测自启、被拒回来）。

use crate::collab_types::task_views::ShareTaskState;

/// 测试里那位同事。
pub(super) const COLLEAGUE: &str = "u-bob";

pub(super) fn state(status: &str, at: &str) -> ShareTaskState {
    ShareTaskState {
        request_id: "req-1".into(),
        status: status.into(),
        status_at: Some(at.into()),
        status_by_user_uuid: Some(COLLEAGUE.into()),
        ..ShareTaskState::default()
    }
}
