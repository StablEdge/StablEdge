//! 纯终端宿主当场拒收的业务帧（`reason = terminal_host`，见 `docs/error-codes.md` §71）：
//! [`TerminalHostFrames`] 是还没登记处理方时的兜底，每条业务帧都回 `desktop_unavailable`。
//!
//! 侧栏分组（`folder.*`、`conversation.move`，Q-257乙）已由宿主处理（`organize.rs`），不再在这里拒收。
use super::super::events::MobileInboundPayload;
use super::super::protocol::Frame;
use super::BusinessFrames;

/// 给手机的「电脑端暂不可用」码（手机端已认识，见 docs/手机随行配对方案.md）。
pub(super) const DESKTOP_UNAVAILABLE: &str = "desktop_unavailable";
/// 纯终端宿主拒收时附带的 `reason`。
const REASON_TERMINAL_HOST: &str = "terminal_host";
const TERMINAL_HOST_MESSAGE: &str =
    "this computer runs without a desktop window; open the desktop app on the computer to continue";

pub(super) struct TerminalHostFrames;

impl BusinessFrames for TerminalHostFrames {
    fn is_window(&self) -> bool {
        false
    }

    fn deliver(&self, payload: MobileInboundPayload) -> Option<Frame> {
        Some(terminal_host_refusal(&payload.frame_id))
    }
}

fn refusal(frame_id: &str, code: &str, message: &str) -> Frame {
    Frame::ack_err_with(
        frame_id,
        code,
        message,
        &serde_json::json!({ "reason": REASON_TERMINAL_HOST }),
    )
}

/// 终端宿主拒收业务帧时回给手机的帧。
fn terminal_host_refusal(frame_id: &str) -> Frame {
    refusal(frame_id, DESKTOP_UNAVAILABLE, TERMINAL_HOST_MESSAGE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(frame_id: &str) -> MobileInboundPayload {
        MobileInboundPayload {
            device_id: "dev_1".into(),
            frame_id: frame_id.into(),
            kind: "message.send".into(),
            body: serde_json::json!({ "text": "hi" }),
        }
    }

    #[test]
    fn terminal_host_refuses_business_frames_with_explicit_ack_err() {
        let frame = TerminalHostFrames
            .deliver(payload("f1"))
            .expect("refused on the spot");
        assert_eq!(frame.kind, super::super::super::protocol::types::ACK);
        assert_eq!(frame.body["re"], "f1");
        assert_eq!(frame.body["ok"], false);
        assert_eq!(frame.body["code"], DESKTOP_UNAVAILABLE);
        assert_eq!(frame.body["reason"], REASON_TERMINAL_HOST);
    }

    #[test]
    fn terminal_host_handler_is_not_a_window() {
        assert!(!TerminalHostFrames.is_window());
    }

    #[test]
    fn refusal_keeps_the_frame_id() {
        let frame = terminal_host_refusal("abc");
        assert_eq!(frame.body["re"], "abc");
        assert!(frame.body["message"]
            .as_str()
            .is_some_and(|m| !m.is_empty()));
    }
}
