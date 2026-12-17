//! 整窗 `conversation.messages` 只发给打开着这条对话的在线设备（bridgeDetail.ts `pushMessages`，§6.26）：
//! 不再广播；没人在看时只记下指纹、不出帧，`conversation.close` 之后这台不再收。
use super::super::types::{BridgeInput, Outgoing};
use super::super::Thread;
use super::{BridgeState, CURSOR_KEY};

impl BridgeState {
    /// 在线、正打开着这条对话的设备，按上线顺序。
    fn viewers_of(&self, thread_id: &str, input: &BridgeInput) -> Vec<String> {
        self.online
            .iter()
            .filter(|device| input.viewing.get(*device).is_some_and(|id| id == thread_id))
            .cloned()
            .collect()
    }

    /// 每台各一帧、各盖一个 `cursor`（TS 每次 `send` 都 `nextCursor()`）。
    pub(super) fn messages_to_viewers(
        &mut self,
        thread: &Thread<'_>,
        input: &BridgeInput,
    ) -> Vec<Outgoing> {
        let viewers = self.viewers_of(thread.id(), input);
        if viewers.is_empty() {
            let key = Self::watched_key(thread, input);
            self.set_watched(thread.id(), key);
            return Vec::new();
        }
        let first = self.messages(thread, input);
        let mut out = Vec::with_capacity(viewers.len());
        for (index, device) in viewers.into_iter().enumerate() {
            let mut frame = first.clone();
            if index > 0 {
                self.cursor += 1;
                frame.body[CURSOR_KEY] = self.cursor.into();
            }
            out.push(Outgoing {
                device: Some(device),
                frame,
            });
        }
        out
    }
}
