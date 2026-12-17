//! 不进主循环的一次性请求（`--stop-host` 这类命令行用法）：发一条、在这条连接上读到它的应答为止，
//! 中间的推送丢掉。有上限地等，宿主不回话时不会一直卡着。

use std::io::{BufRead, BufReader};
use std::time::Duration;

use serde_json::Value;

use super::{parse_line, Bridge};
use crate::msg::{Msg, RemoteError};

/// 一次性请求没拿到应答的原因。
#[derive(Debug)]
pub enum OnceError {
    /// 宿主回了错误。
    Remote(RemoteError),
    /// 应答到之前连接就断了（宿主收到请求马上退出时也会这样）。
    Closed,
    /// 写不出去、读超时等。
    Io(String),
}

impl Bridge {
    /// 发 `method` 并等它的应答，最多等 `timeout`。
    pub fn call_once(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, OnceError> {
        let id = self.request(method, params).map_err(OnceError::Io)?;
        let reader = self
            .stream
            .try_clone()
            .map_err(|e| OnceError::Io(e.to_string()))?;
        reader
            .set_read_timeout(Some(timeout))
            .map_err(|e| OnceError::Io(e.to_string()))?;
        for line in BufReader::new(reader).lines() {
            let line = line.map_err(|e| OnceError::Io(e.to_string()))?;
            match parse_line(&line) {
                Some(Msg::Reply { id: got, result }) if got == id => {
                    return result.map_err(OnceError::Remote);
                }
                _ => {}
            }
        }
        Err(OnceError::Closed)
    }
}
