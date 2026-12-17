//! 知识库读写（bridgeKb.ts `handleKb` / bridgeKbWrite.ts `handleKbWrite`）：整帧交给宿主的
//! [`KbClient`]，回执字段、未知帧与未登录的回法都由它照前端做。整帧截止时间同前端发帧超时
//! （[`FRAME_DEADLINE`]），超时回 [`KbClient::deadline_exceeded`]。图形版这些帧不走 `withFlush`，
//! 这里也不排推送（见 `router.rs` 的 `forces_flush`）。
use std::future::Future;
use std::time::Duration;

use serde_json::Value;

use super::ack::{Ack, Fail};
use crate::kb_client::{KbAckError, KbClient, FRAME_DEADLINE, KB_READ_TYPES, KB_WRITE_TYPES};

/// 宿主共用的一份（`kb_client::shared_client`，终端桥的只读浏览也用它）：连接池与搜索索引缓存共享；
/// 凭据每次请求向 broker 取租约，不在这里持有。
pub(super) fn client() -> &'static KbClient {
    crate::kb_client::shared_client()
}

/// 这一帧归知识库读写处理。
pub(super) fn is_kb(kind: &str) -> bool {
    KB_READ_TYPES.contains(&kind) || KB_WRITE_TYPES.contains(&kind)
}

/// 处理一帧 `kb.*`（读或写）。
pub(super) async fn handle(kind: &str, body: &Value) -> Ack {
    handle_with(client(), kind, body).await
}

async fn handle_with(client: &KbClient, kind: &str, body: &Value) -> Ack {
    if KB_WRITE_TYPES.contains(&kind) {
        within_deadline(client.kb_write(kind, body)).await
    } else {
        // 未知的 `kb.*` 也交给读入口：它先回 `bad_request`「unsupported」，同前端。
        within_deadline(client.kb_read(kind, body)).await
    }
}

/// 包上整帧截止时间，失败换成回执。
pub(super) async fn within_deadline<T>(
    call: impl Future<Output = Result<T, KbAckError>>,
) -> Result<T, Fail> {
    within(FRAME_DEADLINE, call).await
}

async fn within<T>(
    deadline: Duration,
    call: impl Future<Output = Result<T, KbAckError>>,
) -> Result<T, Fail> {
    crate::kb_client::within(deadline, call)
        .await
        .map_err(fail_of)
}

/// kb 回执错误 → 业务回执：码与说明原样给手机，§76 宿主码挂成内部码，只进日志。
pub(super) fn fail_of(error: KbAckError) -> Fail {
    Fail::new(error.code, error.message.unwrap_or_default()).internal(error.host_code)
}

#[cfg(test)]
#[path = "kb_tests.rs"]
mod tests;
