//! `send` 的目标对话解析：把模型传来的（可能不完整的）thread id 换成完整 id。
//!
//! 前缀匹配与可见口径在 [`crate::recall::thread_ref`]，这里只把它的结果翻成 peer 错误码：
//! 前缀太短 / 找不到 → `PEER_THREAD_NOT_FOUND`（找不到时附最接近的可见候选），
//! 命中多条 → `THREAD_ID_AMBIGUOUS`（附候选，不发送）。

use rusqlite::Connection;

use super::service::PeerError;
use super::types::codes;
use crate::recall::thread_ref::{self, Resolution, ThreadRefError};

/// 解析 `raw`；完整 id 原样返回（是否可见由调用方照旧校验）。
pub fn resolve(conn: &Connection, raw: &str) -> Result<Resolution, PeerError> {
    thread_ref::resolve(conn, raw).map_err(|error| to_peer_error(error, raw))
}

fn to_peer_error(error: ThreadRefError, raw: &str) -> PeerError {
    let message = error.message(raw);
    let code = match &error {
        ThreadRefError::Store(_) => codes::STORE_FAILED,
        ThreadRefError::Ambiguous { .. } => codes::THREAD_ID_AMBIGUOUS,
        ThreadRefError::TooShort | ThreadRefError::NotFound(_) => codes::THREAD_NOT_FOUND,
    };
    PeerError::new(code, message).with_thread_candidates(error.into_candidates())
}

#[cfg(test)]
#[path = "thread_target_tests.rs"]
mod tests;
