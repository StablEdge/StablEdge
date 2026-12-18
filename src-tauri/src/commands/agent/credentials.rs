//! 发流前的凭据可用性门禁。`sidecar_port_get` 已在 0.4.7 管道第四笔删掉（sidecar 不再监听端口）。
//!
//! # 这里曾经有什么，为什么删了
//!
//! 本模块原先还实现 `sidecar_credentials_set` —— 前端登录后把 `{backend_url,
//! backend_token, agent_backend_url}` 交给宿主，宿主再 POST 到 Sidecar 的
//! `/credentials`，Sidecar 把它存进内存 config 供后续所有 DAB 请求使用。围绕它长出
//! 了一整套并发簿记：`BackendCredentials { gen, pushed }`、`credentials_push_lock`、
//! `ensure_credentials_pushed` 的重试循环、以及发流前强制重推的
//! `ensure_credentials_fresh`。
//!
//! 那套设计有一个无法通过调参消除的缺陷：token 有三份副本（前端、宿主、Sidecar），
//! 而对齐是**异步**的。推送在途、推送失败被降级为 warn、Sidecar 热重载丢内存态——
//! 任何一种都会让 Sidecar 拿着一份比宿主旧的 token 去访问 DAB。`gen`/`pushed` 的五
//! 轮 TOCTOU 修复只是让"哪一份最新"这件事在宿主内部自洽，并不能让 Sidecar 手里那份
//! 变新。流式偶发 401 就是从这个缝里出来的。
//!
//! 现在 Sidecar 不再持有 token：它在每次访问 DAB 前向宿主申请一份凭据租约（见
//! `crate::credentials`），宿主在签发时同步完成必要的刷新。副本只剩一份，也就没有
//! 需要对齐的窗口，`gen` / `pushed` / 推送重试 / 发流前重推全部随之失去意义。

use crate::credentials::LeaseRequest;
use crate::state::AppState;
use tokio::sync::watch;

/// 槽位已登记而上游请求还未发出，没人能替宿主发收尾帧。已取消或同时就绪都优先停止。
pub(super) async fn preflight_or_abort<T>(
    abort: &mut watch::Receiver<bool>,
    preflight: impl std::future::Future<Output = T>,
    on_abort: impl FnOnce(),
) -> Option<T> {
    tokio::select! {
        biased;
        _ = abort.wait_for(|stopped| *stopped) => {
            on_abort();
            None
        }
        result = preflight => Some(result),
    }
}

/// 发流前要求的最小剩余 TTL（秒）。
///
/// 只影响"宿主是否顺手提前续一次"：流中途过期由 Sidecar 每轮重新申请租约兜住。
const STREAM_LEASE_MINIMUM_TTL_SECS: i64 = 120;

/// 建流前确认宿主签得出一份可用凭据。
///
/// 这不是发凭据——Sidecar 会自己按轮申请租约，宿主是唯一权威。这里只是**提前**把
/// "会话已经不可用"变成一次发送失败：否则用户会先看到一条流起来，几秒后才收到一个
/// 流内 401，而那时已经写下了半条助手消息。
///
/// 顺带一个副作用是有价值的：如果 token 快到期，这次调用会让宿主同步续一次，于是
/// 首轮 DAB 请求不必自己等刷新。
///
/// 不经 DAB 的形态（本地模型核心：没有登录、没有 broker 会话）直接放行：那里的推理不用租约，
/// 去问 broker 只会得到 `CREDENTIAL_NOT_AUTHENTICATED`，把每条消息都挡在建流之前（P-004）。
pub(super) async fn ensure_credentials_available(state: &AppState) -> Result<(), String> {
    if !crate::flavor::caps::DAB_GATEWAY {
        return Ok(());
    }
    state
        .credential_broker
        .ensure_lease(LeaseRequest {
            minimum_ttl_secs: Some(STREAM_LEASE_MINIMUM_TTL_SECS),
            ..Default::default()
        })
        .await
        .map(|_| ())
        .map_err(|error| format!("{}: {error}", error.code()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::{pending, ready};

    #[tokio::test]
    async fn already_stopped_does_not_start_preflight() {
        let (_tx, mut rx) = watch::channel(true);
        let mut frames = 0;
        let res = preflight_or_abort(&mut rx, async { panic!("cancelled") }, || frames += 1).await;
        assert_eq!(res, None::<()>);
        assert_eq!(frames, 1);
    }

    #[tokio::test]
    async fn stop_while_waiting_finishes_once() {
        let (tx, mut rx) = watch::channel(false);
        let mut frames = 0;
        let wait = preflight_or_abort(&mut rx, pending::<()>(), || frames += 1);
        let (res, _) = tokio::join!(biased; wait, async { tx.send(true).unwrap() });
        assert_eq!(res, None);
        assert_eq!(frames, 1);
    }

    #[tokio::test]
    async fn preflight_errors_are_not_cancellations() {
        let (_tx, mut rx) = watch::channel(false);
        let result = Err::<(), _>("auth");
        let res = preflight_or_abort(&mut rx, ready(result), || panic!("unexpected stop")).await;
        assert_eq!(res, Some(result));
    }
}
