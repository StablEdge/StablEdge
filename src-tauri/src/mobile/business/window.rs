//! 图形版的处理方：发 `MOBILE_INBOUND` 给前端，发不出去回 `desktop_unavailable`（与改造前同码同文）。
use super::super::events::MobileInboundPayload;
use super::super::protocol::Frame;
use super::refusal::DESKTOP_UNAVAILABLE;
use super::BusinessFrames;

pub(super) struct WindowFrames;

impl BusinessFrames for WindowFrames {
    fn is_window(&self) -> bool {
        true
    }

    fn deliver(&self, payload: MobileInboundPayload) -> Option<Frame> {
        let frame_id = payload.frame_id.clone();
        crate::host::emit(crate::ipc::constants::events::MOBILE_INBOUND, payload)
            .err()
            .map(|_| {
                Frame::ack_err(
                    &frame_id,
                    DESKTOP_UNAVAILABLE,
                    "desktop window is not ready",
                )
            })
    }
}
