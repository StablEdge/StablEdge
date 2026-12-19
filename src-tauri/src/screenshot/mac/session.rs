//! macOS 截图会话账本（纯逻辑）：同一时刻至多一次会话；结果按会话 id 暂存，只给目标窗口取一次，
//! 到期丢弃。比 Windows 的账本简单：冻结帧只放在主线程的覆盖层里，账本只记各屏显示器
//! （提交时按它校验尺寸）和覆盖层是否已显示（看门超时用）。

use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::screen_capture::Monitor;

/// 正在进行的会话。
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Active {
    pub(super) id: String,
    pub(super) target_label: String,
    pub(super) auto_send: bool,
    /// 截图前藏起来的本应用窗口（label），结束时按它恢复。
    pub(super) hidden: Vec<String>,
    /// 各屏显示器（宽高是物理像素），取完帧后补上。
    pub(super) monitors: Vec<Monitor>,
    /// 覆盖层已全部显示。
    pub(super) shown: bool,
}

#[derive(Debug)]
struct Stored {
    png: Vec<u8>,
    target_label: String,
    at: Instant,
}

/// 取结果失败的原因。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TakeError {
    /// 已被取走或已过期。
    Gone,
    /// 调用方不是目标窗口（不消费）。
    WrongWindow,
}

#[derive(Debug, Default)]
pub(super) struct Book {
    active: Option<Active>,
    results: HashMap<String, Stored>,
}

impl Book {
    /// 开新会话；已有会话时返回它的 id。
    pub(super) fn begin(
        &mut self,
        id: &str,
        target_label: &str,
        auto_send: bool,
    ) -> Result<(), String> {
        if let Some(active) = &self.active {
            return Err(active.id.clone());
        }
        self.active = Some(Active {
            id: id.to_owned(),
            target_label: target_label.to_owned(),
            auto_send,
            hidden: Vec::new(),
            monitors: Vec::new(),
            shown: false,
        });
        Ok(())
    }

    fn active_mut(&mut self, id: &str) -> Option<&mut Active> {
        self.active.as_mut().filter(|active| active.id == id)
    }

    /// 记下各屏显示器；会话已不是它时返回 `false`。
    pub(super) fn attach_monitors(&mut self, id: &str, monitors: Vec<Monitor>) -> bool {
        self.active_mut(id)
            .map(|active| active.monitors = monitors)
            .is_some()
    }

    /// 第 `index` 块屏的显示器。
    pub(super) fn monitor(&self, id: &str, index: usize) -> Option<Monitor> {
        let active = self.active.as_ref().filter(|active| active.id == id)?;
        active.monitors.get(index).copied()
    }

    /// 覆盖层显示了；会话已不是它时返回 `false`。
    pub(super) fn mark_shown(&mut self, id: &str) -> bool {
        self.active_mut(id)
            .map(|active| active.shown = true)
            .is_some()
    }

    pub(super) fn is_shown(&self, id: &str) -> bool {
        self.active
            .as_ref()
            .is_some_and(|active| active.id == id && active.shown)
    }

    pub(super) fn current_id(&self) -> Option<&str> {
        self.active.as_ref().map(|active| active.id.as_str())
    }

    /// 记下藏起的窗口；会话已不是它时返回 `false`（调用方自己恢复）。
    pub(super) fn set_hidden(&mut self, id: &str, hidden: Vec<String>) -> bool {
        match &mut self.active {
            Some(active) if active.id == id => {
                active.hidden = hidden;
                true
            }
            _ => false,
        }
    }

    /// 结束会话并交回它；已经结束过返回 `None`。
    pub(super) fn finish(&mut self, id: &str) -> Option<Active> {
        if self.current_id() != Some(id) {
            return None;
        }
        self.active.take()
    }

    pub(super) fn store_result(
        &mut self,
        id: &str,
        png: Vec<u8>,
        target_label: &str,
        now: Instant,
    ) {
        self.results.insert(
            id.to_owned(),
            Stored {
                png,
                target_label: target_label.to_owned(),
                at: now,
            },
        );
    }

    /// 目标窗口取结果：只给目标窗口、只给一次；过期视同已取走。
    pub(super) fn take_result(
        &mut self,
        caller_label: &str,
        id: &str,
        now: Instant,
        ttl: Duration,
    ) -> Result<Vec<u8>, TakeError> {
        let Some(stored) = self.results.get(id) else {
            return Err(TakeError::Gone);
        };
        if now.duration_since(stored.at) > ttl {
            self.results.remove(id);
            return Err(TakeError::Gone);
        }
        if stored.target_label != caller_label {
            return Err(TakeError::WrongWindow);
        }
        self.results
            .remove(id)
            .map(|stored| stored.png)
            .ok_or(TakeError::Gone)
    }

    /// 丢掉到期没人取的结果。
    pub(super) fn expire(&mut self, now: Instant, ttl: Duration) {
        self.results
            .retain(|_, stored| now.duration_since(stored.at) <= ttl);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TTL: Duration = Duration::from_secs(60);

    #[test]
    fn only_one_session_at_a_time() {
        let mut book = Book::default();
        assert_eq!(book.begin("a", "main", false), Ok(()));
        assert_eq!(book.begin("b", "main", false), Err("a".to_owned()));
        assert!(book.set_hidden("a", vec!["main".into()]));
        assert!(!book.set_hidden("b", Vec::new()));
        let finished = book.finish("a").unwrap();
        assert_eq!(finished.hidden, vec!["main".to_owned()]);
        assert!(book.finish("a").is_none());
        assert_eq!(book.begin("b", "main", true), Ok(()));
    }

    #[test]
    fn monitors_and_shown_belong_to_the_current_session() {
        let mut book = Book::default();
        let monitor = Monitor {
            x: 0,
            y: 0,
            width: 2880,
            height: 1800,
            scale_factor: 2.0,
            primary: true,
        };
        assert!(!book.attach_monitors("a", vec![monitor]));
        book.begin("a", "main", false).unwrap();
        assert!(book.attach_monitors("a", vec![monitor]));
        assert_eq!(book.monitor("a", 0), Some(monitor));
        assert_eq!(book.monitor("a", 1), None);
        assert_eq!(book.monitor("b", 0), None);
        assert!(!book.is_shown("a"));
        assert!(!book.mark_shown("b"));
        assert!(book.mark_shown("a"));
        assert!(book.is_shown("a"));
    }

    #[test]
    fn result_goes_to_the_target_once() {
        let mut book = Book::default();
        let now = Instant::now();
        book.store_result("a", vec![1, 2], "main", now);
        assert_eq!(
            book.take_result("workspace-1", "a", now, TTL),
            Err(TakeError::WrongWindow)
        );
        assert_eq!(book.take_result("main", "a", now, TTL), Ok(vec![1, 2]));
        assert_eq!(
            book.take_result("main", "a", now, TTL),
            Err(TakeError::Gone)
        );
    }

    #[test]
    fn expired_results_are_gone() {
        let mut book = Book::default();
        let now = Instant::now();
        book.store_result("a", vec![1], "main", now);
        book.store_result("b", vec![2], "main", now);
        let later = now + TTL + Duration::from_secs(1);
        assert_eq!(
            book.take_result("main", "a", later, TTL),
            Err(TakeError::Gone)
        );
        book.expire(later, TTL);
        assert_eq!(
            book.take_result("main", "b", now, TTL),
            Err(TakeError::Gone)
        );
    }
}
