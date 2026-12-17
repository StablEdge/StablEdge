//! 截图会话与结果的账本（纯逻辑，不碰窗口与系统调用；时间由调用方传入，便于单测）。
//!
//! 同一时间只有一个会话：取帧中（还没有屏）→ 框选中（每屏一帧，框选窗口逐个 ready 后一起显示）
//! → 结束（[`Book::finish`] 取走）。结果 PNG 按会话 id 暂存，只给目标窗口取一次，
//! [`RESULT_TTL`] 内没人取就丢。

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Instant;

use super::constants::RESULT_TTL;
use crate::ipc::constants::windows::SCREENSHOT_OVERLAY_WINDOW_PREFIX;
use crate::screen_capture::Monitor;
use crate::screenshot::types::{ScreenshotOverlayBootstrap, ScreenshotPhysicalRect};

/// 框选窗口 label 里会话 id 与屏号之间的分隔符（会话 id 本身不含它）。
const LABEL_INDEX_SEPARATOR: char = '-';

/// 第 `index` 块屏的框选窗口 label：`screenshot-overlay-<session>-<index>`。
pub(crate) fn overlay_label(session_id: &str, index: usize) -> String {
    format!("{SCREENSHOT_OVERLAY_WINDOW_PREFIX}{session_id}{LABEL_INDEX_SEPARATOR}{index}")
}

/// 从框选窗口 label 取回 `(会话 id, 屏号)`；不是框选窗口或写法不对返回 `None`。
pub(crate) fn parse_overlay_label(label: &str) -> Option<(&str, usize)> {
    let rest = label.strip_prefix(SCREENSHOT_OVERLAY_WINDOW_PREFIX)?;
    let (session_id, index) = rest.rsplit_once(LABEL_INDEX_SEPARATOR)?;
    if session_id.is_empty() || index.is_empty() || !index.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some((session_id, index.parse().ok()?))
}

/// 一块屏：显示器几何与冻结帧（不透明 BGRA，物理像素，行紧排）。
pub(crate) struct Screen {
    pub(crate) monitor: Monitor,
    /// 原生覆盖层和账本共用这一份（`Arc`），CPU 侧只留一份整帧。
    pub(crate) frame: Arc<Vec<u8>>,
    ready: bool,
}

impl Screen {
    pub(crate) fn new(monitor: Monitor, frame: Vec<u8>) -> Self {
        Self {
            monitor,
            frame: Arc::new(frame),
            ready: false,
        }
    }
}

pub(crate) struct Session {
    pub(crate) id: String,
    /// 结果送去的窗口：按钮触发 = 发起窗口，快捷键 = 主窗口。
    pub(crate) target_label: String,
    pub(crate) auto_send: bool,
    /// 开始时隐藏的本应用窗口，结束时按这个列表恢复。
    pub(crate) hidden: Vec<String>,
    screens: Vec<Screen>,
    shown: bool,
}

impl Session {
    pub(crate) fn monitors(&self) -> Vec<Monitor> {
        self.screens.iter().map(|screen| screen.monitor).collect()
    }

    pub(crate) fn labels(&self) -> Vec<String> {
        (0..self.screens.len())
            .map(|index| overlay_label(&self.id, index))
            .collect()
    }
}

/// [`Book::mark_ready`] 的结果。
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum ReadyOutcome {
    /// 还有屏没画好。
    Waiting,
    /// 这一下凑齐了：该一起显示了（只出现一次）。
    AllReady { monitors: Vec<Monitor> },
    /// 早就显示过了（窗口重载后再报 ready）。
    AlreadyShown,
}

/// [`Book::take_result`] 失败的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TakeError {
    /// 已被取走或超时丢弃。
    Gone,
    /// 调用方不是目标窗口；结果原样留着。
    WrongWindow,
}

struct StoredResult {
    png: Vec<u8>,
    target_label: String,
    stored_at: Instant,
}

#[derive(Default)]
pub(crate) struct Book {
    current: Option<Session>,
    results: HashMap<String, StoredResult>,
}

impl Book {
    pub(crate) fn current_id(&self) -> Option<&str> {
        self.current.as_ref().map(|session| session.id.as_str())
    }

    pub(crate) fn current(&self) -> Option<&Session> {
        self.current.as_ref()
    }

    /// 开一个新会话（取帧中）；已有会话时返回它的 id，不开新的。
    pub(crate) fn begin(
        &mut self,
        id: &str,
        target_label: &str,
        auto_send: bool,
    ) -> Result<(), String> {
        if let Some(existing) = self.current_id() {
            return Err(existing.to_owned());
        }
        self.current = Some(Session {
            id: id.to_owned(),
            target_label: target_label.to_owned(),
            auto_send,
            hidden: Vec::new(),
            screens: Vec::new(),
            shown: false,
        });
        Ok(())
    }

    fn session_mut(&mut self, id: &str) -> Option<&mut Session> {
        self.current.as_mut().filter(|session| session.id == id)
    }

    /// 记下隐藏了哪些窗口；会话已经没了返回 `false`（调用方自己恢复）。
    pub(crate) fn set_hidden(&mut self, id: &str, hidden: Vec<String>) -> bool {
        let Some(session) = self.session_mut(id) else {
            return false;
        };
        session.hidden = hidden;
        true
    }

    /// 放入每屏的冻结帧，进入框选；会话已经没了返回 `false`。
    pub(crate) fn attach_screens(&mut self, id: &str, screens: Vec<Screen>) -> bool {
        let Some(session) = self.session_mut(id) else {
            return false;
        };
        session.screens = screens;
        true
    }

    /// 按框选窗口 label 找到当前会话里的那块屏；迟到的调用（会话已结束、别的会话、屏号越界）返回 `None`。
    pub(crate) fn locate(&self, label: &str) -> Option<(&Session, usize)> {
        let (session_id, index) = parse_overlay_label(label)?;
        let session = self.current.as_ref().filter(|s| s.id == session_id)?;
        (index < session.screens.len()).then_some((session, index))
    }

    pub(crate) fn bootstrap(&self, label: &str) -> Option<ScreenshotOverlayBootstrap> {
        let (session, index) = self.locate(label)?;
        let monitor = session.screens[index].monitor;
        Some(ScreenshotOverlayBootstrap {
            session_id: session.id.clone(),
            monitor_index: u32::try_from(index).ok()?,
            monitor_count: u32::try_from(session.screens.len()).ok()?,
            physical: ScreenshotPhysicalRect {
                x: monitor.x,
                y: monitor.y,
                width: monitor.width,
                height: monitor.height,
            },
            scale_factor: monitor.scale_factor,
        })
    }

    /// 旧 WebView 框选窗口取帧：给共享的 BGRA 帧，调用方出锁后再转 RGBA。
    pub(crate) fn frame(&self, label: &str) -> Option<Arc<Vec<u8>>> {
        let (session, index) = self.locate(label)?;
        Some(Arc::clone(&session.screens[index].frame))
    }

    /// 当前会话的各屏（显示器 + 冻结帧），给原生覆盖层用；帧是共享的，不复制。
    pub(crate) fn frames(&self, id: &str) -> Option<Vec<(Monitor, Arc<Vec<u8>>)>> {
        let session = self.current.as_ref().filter(|session| session.id == id)?;
        Some(
            session
                .screens
                .iter()
                .map(|screen| (screen.monitor, Arc::clone(&screen.frame)))
                .collect(),
        )
    }

    /// 当前会话第 `index` 块屏；不是当前会话或屏号越界返回 `None`。
    pub(crate) fn monitor(&self, id: &str, index: usize) -> Option<Monitor> {
        let session = self.current.as_ref().filter(|session| session.id == id)?;
        session.screens.get(index).map(|screen| screen.monitor)
    }

    /// 原生覆盖层画好首帧并显示了；不是当前会话返回 `false`。
    pub(crate) fn mark_shown(&mut self, id: &str) -> bool {
        let Some(session) = self.session_mut(id) else {
            return false;
        };
        session.shown = true;
        true
    }

    pub(crate) fn mark_ready(&mut self, label: &str) -> Option<ReadyOutcome> {
        let (session_id, index) = {
            let (session, index) = self.locate(label)?;
            (session.id.clone(), index)
        };
        let session = self.session_mut(&session_id)?;
        if session.shown {
            return Some(ReadyOutcome::AlreadyShown);
        }
        session.screens[index].ready = true;
        if !session.screens.iter().all(|screen| screen.ready) {
            return Some(ReadyOutcome::Waiting);
        }
        session.shown = true;
        Some(ReadyOutcome::AllReady {
            monitors: session.monitors(),
        })
    }

    pub(crate) fn is_shown(&self, id: &str) -> bool {
        self.current
            .as_ref()
            .is_some_and(|session| session.id == id && session.shown)
    }

    /// 结束会话并取走它（冻结帧随之释放）；不是当前会话返回 `None`（已经结束过）。
    pub(crate) fn finish(&mut self, id: &str) -> Option<Session> {
        if self.current_id() != Some(id) {
            return None;
        }
        self.current.take()
    }

    pub(crate) fn store_result(
        &mut self,
        id: &str,
        png: Vec<u8>,
        target_label: &str,
        now: Instant,
    ) {
        self.expire(now);
        self.results.insert(
            id.to_owned(),
            StoredResult {
                png,
                target_label: target_label.to_owned(),
                stored_at: now,
            },
        );
    }

    /// 取结果：只有目标窗口能取，取一次即删；调用方不对时不消费。
    pub(crate) fn take_result(
        &mut self,
        caller_label: &str,
        id: &str,
        now: Instant,
    ) -> Result<Vec<u8>, TakeError> {
        self.expire(now);
        let stored = self.results.get(id).ok_or(TakeError::Gone)?;
        if stored.target_label != caller_label {
            return Err(TakeError::WrongWindow);
        }
        self.results
            .remove(id)
            .map(|stored| stored.png)
            .ok_or(TakeError::Gone)
    }

    /// 丢掉放了超过 [`RESULT_TTL`] 的结果。
    pub(crate) fn expire(&mut self, now: Instant) {
        self.results
            .retain(|_, stored| now.saturating_duration_since(stored.stored_at) <= RESULT_TTL);
    }

    #[cfg(test)]
    pub(crate) fn has_result(&self, id: &str) -> bool {
        self.results.contains_key(id)
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
