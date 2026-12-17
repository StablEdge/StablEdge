//! WebSocket 握手回调：只放行配对通道路径，其余一律 404。
use tokio_tungstenite::tungstenite::handshake::server::{
    Callback, ErrorResponse, Request, Response,
};
use tokio_tungstenite::tungstenite::http::StatusCode;

use super::server::WS_PATH;

/// 用 trait impl 而不是 fn / 闭包：返回类型由 tungstenite 规定，不能为 clippy::result_large_err 装箱。
pub(super) struct PathCheck;

impl Callback for PathCheck {
    fn on_request(self, request: &Request, response: Response) -> Result<Response, ErrorResponse> {
        if request.uri().path() == WS_PATH {
            return Ok(response);
        }
        let mut reject = ErrorResponse::new(None);
        *reject.status_mut() = StatusCode::NOT_FOUND;
        Err(reject)
    }
}
