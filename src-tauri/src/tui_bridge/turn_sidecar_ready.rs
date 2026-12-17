//! 发一轮前等本机 sidecar 能接请求。
//!
//! 宿主冷启动时，sidecar 进程拉起后还要一两秒才过健康检查、推完用户目录 scope。这段时间里发流会直接
//! 失败（`AGENT_OP_FAILED`），而这时用户消息已经写进对话，重发就会多一条。云端沙箱每次冷启动都会撞上
//! （云 Agent 12-05 实测）。所以在写任何东西之前先等它就绪，最多等 [`WAIT_LIMIT`]；等不到也照常往下走，
//! 由发流报原来的错。
//!
//! 就绪以 `AppState::sidecar_lifecycle` 为准（`Ready` 的契约见 `state::sidecar_lifecycle`：健康检查过了、
//! scope 也推下去了）。管道化以后 sidecar 不再监听端口，宿主这边没有端口可探，只看这份快照。
//! 启动已经失败（`Failed`）时不再等：等也等不来，让发流直接报错。

use std::time::{Duration, Instant};

use crate::state::{AppState, SidecarLifecycle};
use crate::tui_bridge::LOG_TARGET;

/// 最多等多久（宿主自己的健康检查上限是 10 秒，冷启动还要算上拉起进程）。
const WAIT_LIMIT: Duration = Duration::from_secs(30);
/// 两次查看之间隔多久。
const POLL: Duration = Duration::from_millis(250);

/// 等到 sidecar 进入 `Ready`，或者启动已失败，或者等满 [`WAIT_LIMIT`]。
pub(super) async fn wait_sidecar_ready(state: &AppState) {
    let deadline = Instant::now() + WAIT_LIMIT;
    let mut waited = false;
    loop {
        let now = state.sidecar_lifecycle.read().await.clone();
        match now {
            SidecarLifecycle::Ready { generation } => {
                if waited {
                    tracing::info!(target: LOG_TARGET, generation, "sidecar ready, turn proceeds");
                }
                return;
            }
            SidecarLifecycle::Failed { ref code, .. } => {
                tracing::warn!(target: LOG_TARGET, code = %code, "sidecar failed to start, sending anyway");
                return;
            }
            SidecarLifecycle::Unknown | SidecarLifecycle::Restarting { .. } => {}
        }
        if Instant::now() >= deadline {
            tracing::warn!(target: LOG_TARGET, lifecycle = ?now, "sidecar not ready, sending anyway");
            return;
        }
        waited = true;
        tokio::time::sleep(POLL).await;
    }
}
