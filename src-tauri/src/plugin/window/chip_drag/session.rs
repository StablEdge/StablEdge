//! 宿主拖拽会话：全进程只有一个（系统光标只有一个，同一时刻只可能拖一个包裹）。
//!
//! 时间一律由调用方注入（`now`），单测不必真等。会话只记身份与节流状态，不存包裹内容：
//! 内容由主窗口在 start 时查声明、交宿主 resolve 清洗。

use std::time::{Duration, Instant};

/// 一次跨窗口拖拽。只能由带用户手势的 `start` 开启（见 [`super::admit`]）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DragSession {
    pub caller_label: String,
    pub instance_id: String,
    pub plugin_id: String,
    pub drag_id: String,
    pub started_at: Instant,
    /// 上一次给主窗口投 `move` 的时刻。
    pub last_move_at: Option<Instant>,
    /// 上一次投给主窗口的是「在主窗口内」的点。离开时只补投一次 `None`。
    pub over_main: bool,
}

impl DragSession {
    pub(crate) fn new(
        caller_label: &str,
        instance_id: &str,
        plugin_id: &str,
        drag_id: &str,
        now: Instant,
    ) -> Self {
        Self {
            caller_label: caller_label.to_string(),
            instance_id: instance_id.to_string(),
            plugin_id: plugin_id.to_string(),
            drag_id: drag_id.to_string(),
            started_at: now,
            last_move_at: None,
            over_main: false,
        }
    }
}

/// 核对会话失败的三种情形。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SessionFault {
    /// 没有进行中的拖拽（已结束、已取消、从未开始）。
    Missing,
    /// 有拖拽，但调用方窗口、实例或 `drag_id` 对不上；不动那个会话。
    Mismatch,
    /// 对得上但已超过总时长上限；会话已被移除，交回给调用方发取消（装箱，免得 `Err` 变体过大）。
    Expired(Box<DragSession>),
}

/// 调用方身份三元组（label 由宿主取，不来自请求）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct SessionKey<'a> {
    pub caller_label: &'a str,
    pub instance_id: &'a str,
    pub drag_id: &'a str,
}

/// 单会话槽。
#[derive(Debug, Default)]
pub(crate) struct SessionSlot {
    current: Option<DragSession>,
}

impl SessionSlot {
    /// 开一个新会话；返回被取代的旧会话（调用方据此给主窗口发 `cancel("superseded")`）。
    pub(crate) fn begin(&mut self, session: DragSession) -> Option<DragSession> {
        self.current.replace(session)
    }

    fn matches(session: &DragSession, key: SessionKey<'_>) -> bool {
        session.caller_label == key.caller_label
            && session.instance_id == key.instance_id
            && session.drag_id == key.drag_id
    }

    /// 核对并取出可变引用；过期则移除并返回 `Expired`。
    pub(crate) fn check(
        &mut self,
        key: SessionKey<'_>,
        now: Instant,
        max_duration: Duration,
    ) -> Result<&mut DragSession, SessionFault> {
        let session = self.current.as_ref().ok_or(SessionFault::Missing)?;
        if !Self::matches(session, key) {
            return Err(SessionFault::Mismatch);
        }
        if now.saturating_duration_since(session.started_at) > max_duration {
            let expired = self.current.take().ok_or(SessionFault::Missing)?;
            return Err(SessionFault::Expired(Box::new(expired)));
        }
        self.current.as_mut().ok_or(SessionFault::Missing)
    }

    /// 核对并结束会话（end、cancel、release 都是终态；谁先调到算谁，后到的拿到 `Missing`）。
    pub(crate) fn finish(
        &mut self,
        key: SessionKey<'_>,
        now: Instant,
        max_duration: Duration,
    ) -> Result<DragSession, SessionFault> {
        self.check(key, now, max_duration)?;
        self.current.take().ok_or(SessionFault::Missing)
    }

    /// 超时看门狗：会话仍是这一个 `drag_id` 且已过期时移除并交回。
    pub(crate) fn expire_if(
        &mut self,
        drag_id: &str,
        now: Instant,
        max_duration: Duration,
    ) -> Option<DragSession> {
        let session = self.current.as_ref()?;
        let due = session.drag_id == drag_id
            && now.saturating_duration_since(session.started_at) > max_duration;
        if due {
            self.current.take()
        } else {
            None
        }
    }
}

/// 这一帧要不要给主窗口投 `move`：在主窗口内按 `min_interval` 节流；离开主窗口只补投一次 `None`。
pub(crate) fn should_emit_move(
    session: &mut DragSession,
    over_main: bool,
    now: Instant,
    min_interval: Duration,
) -> bool {
    if !over_main {
        let left = session.over_main;
        session.over_main = false;
        if left {
            session.last_move_at = Some(now);
        }
        return left;
    }
    let due = session
        .last_move_at
        .is_none_or(|last| now.saturating_duration_since(last) >= min_interval);
    if due {
        session.last_move_at = Some(now);
        session.over_main = true;
    }
    due
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAX: Duration = super::super::CHIP_DRAG_MAX_DURATION;
    const FRAME: Duration = Duration::from_millis(8);

    fn key<'a>(label: &'a str, drag_id: &'a str) -> SessionKey<'a> {
        SessionKey {
            caller_label: label,
            instance_id: "inst-1",
            drag_id,
        }
    }

    fn slot_with(now: Instant) -> SessionSlot {
        let mut slot = SessionSlot::default();
        assert!(slot
            .begin(DragSession::new(
                "plugin-window-1",
                "inst-1",
                "p",
                "d1",
                now
            ))
            .is_none());
        slot
    }

    #[test]
    fn matching_session_passes_until_max_duration() {
        let t0 = Instant::now();
        let mut slot = slot_with(t0);
        assert!(slot
            .check(key("plugin-window-1", "d1"), t0 + MAX, MAX)
            .is_ok());
        let ended = slot
            .finish(key("plugin-window-1", "d1"), t0 + MAX, MAX)
            .unwrap();
        assert_eq!(ended.drag_id, "d1");
        assert_eq!(
            slot.check(key("plugin-window-1", "d1"), t0, MAX),
            Err(SessionFault::Missing)
        );
    }

    #[test]
    fn expired_session_is_removed_and_returned() {
        let t0 = Instant::now();
        let mut slot = slot_with(t0);
        let late = t0 + MAX + Duration::from_millis(1);
        match slot.finish(key("plugin-window-1", "d1"), late, MAX) {
            Err(SessionFault::Expired(session)) => assert_eq!(session.drag_id, "d1"),
            other => panic!("expected expiry, got {other:?}"),
        }
        assert_eq!(
            slot.check(key("plugin-window-1", "d1"), late, MAX),
            Err(SessionFault::Missing)
        );
    }

    #[test]
    fn mismatched_caller_or_drag_id_is_rejected_without_ending_session() {
        let t0 = Instant::now();
        let mut slot = slot_with(t0);
        assert_eq!(
            slot.finish(key("plugin-window-2", "d1"), t0, MAX),
            Err(SessionFault::Mismatch)
        );
        assert_eq!(
            slot.finish(key("plugin-window-1", "d2"), t0, MAX),
            Err(SessionFault::Mismatch)
        );
        let other_instance = SessionKey {
            caller_label: "plugin-window-1",
            instance_id: "inst-2",
            drag_id: "d1",
        };
        assert_eq!(
            slot.finish(other_instance, t0, MAX),
            Err(SessionFault::Mismatch)
        );
        assert!(slot.check(key("plugin-window-1", "d1"), t0, MAX).is_ok());
    }

    #[test]
    fn new_start_supersedes_previous_session() {
        let t0 = Instant::now();
        let mut slot = slot_with(t0);
        let replaced = slot.begin(DragSession::new("plugin-window-2", "inst-9", "q", "d2", t0));
        assert_eq!(replaced.map(|s| s.drag_id), Some("d1".to_string()));
        assert_eq!(
            slot.check(key("plugin-window-1", "d1"), t0, MAX),
            Err(SessionFault::Mismatch)
        );
    }

    #[test]
    fn watchdog_only_expires_its_own_overdue_session() {
        let t0 = Instant::now();
        let mut slot = slot_with(t0);
        assert!(slot.expire_if("d1", t0 + MAX, MAX).is_none());
        assert!(slot.expire_if("other", t0 + MAX * 2, MAX).is_none());
        assert!(slot.expire_if("d1", t0 + MAX * 2, MAX).is_some());
        assert!(slot.expire_if("d1", t0 + MAX * 2, MAX).is_none());
    }

    #[test]
    fn moves_are_throttled_per_frame_and_leave_is_sent_once() {
        let t0 = Instant::now();
        let mut session = DragSession::new("l", "i", "p", "d", t0);
        assert!(!should_emit_move(&mut session, false, t0, FRAME));
        assert!(should_emit_move(&mut session, true, t0, FRAME));
        assert!(!should_emit_move(
            &mut session,
            true,
            t0 + Duration::from_millis(3),
            FRAME
        ));
        assert!(should_emit_move(&mut session, true, t0 + FRAME, FRAME));
        assert!(should_emit_move(&mut session, false, t0 + FRAME, FRAME));
        assert!(!should_emit_move(
            &mut session,
            false,
            t0 + FRAME * 2,
            FRAME
        ));
    }
}
