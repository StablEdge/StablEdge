//! 手机上可以直接处理的两类卡共用的会话入口：密钥类卡（§6.22，`secret_input_flow`）和同事卡
//! （同事三线接口 §6，`colleague_confirm_flow`）。`server.rs` 只认这一处：会话开始登记两边的能力，
//! 两种提交帧都在宿主处理、不转前端。顺带把这次握手有没有声明 `inbox` 记进账本（[`super::inbox_caps`]）。
use super::link::Link;
use super::protocol::{types, Caps, Frame};
use super::{colleague_confirm_flow as colleague, secret_input_flow as secret};

/// 会话结束丢弃时两边一起注销。
pub(super) struct SessionCaps {
    _secret: secret::SessionCaps,
    _colleague: colleague::SessionCaps,
}

pub(super) fn session(device_id: &str, conn_id: u64, caps: Caps) -> SessionCaps {
    super::inbox_caps::remember(device_id, caps.inbox);
    SessionCaps {
        _secret: secret::session(device_id, conn_id, caps),
        _colleague: colleague::session(device_id, conn_id, caps),
    }
}

/// 由宿主处理、不转前端的提交帧。
pub(super) fn is_submit(kind: &str) -> bool {
    kind == types::SECRET_SUBMIT || kind == types::COLLEAGUE_SUBMIT
}

/// 返回 `false` 表示要断开（回执发送失败）。
pub(super) async fn on_submit(device_id: &str, ws: &mut Link, frame: Frame) -> bool {
    if frame.kind == types::COLLEAGUE_SUBMIT {
        colleague::on_submit(device_id, ws, frame).await
    } else {
        secret::on_submit(device_id, ws, frame).await
    }
}
