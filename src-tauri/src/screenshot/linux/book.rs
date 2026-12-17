//! Linux 截图的账本：同一时刻最多一次进行中的会话，加上最多一份等目标窗口来取的结果。
//! 语义与 Windows 一致：结果只给目标窗口、只给一次，过了 `RESULT_TTL` 就丢。

use std::time::{Duration, Instant};

/// 进行中的会话。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Active {
    pub(super) id: String,
    pub(super) target_label: String,
    pub(super) auto_send: bool,
    /// 「截图时隐藏本应用窗口」藏起的窗口，结束时按原样恢复。
    pub(super) hidden: Vec<String>,
}

#[derive(Debug)]
struct Held {
    id: String,
    target_label: String,
    png: Vec<u8>,
    stored_at: Instant,
}

/// 取结果为什么没取到。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TakeError {
    /// 已被取走、到期丢弃，或根本没有这份结果。
    Gone,
    /// 调用方不是结果的目标窗口（不消费）。
    WrongWindow,
}

#[derive(Debug, Default)]
pub(super) struct Book {
    active: Option<Active>,
    held: Option<Held>,
}

impl Book {
    /// 开新会话；已有会话时不开，返回已有会话的 id。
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
        });
        Ok(())
    }

    /// 记下藏起的窗口；会话已经不是它了返回 `false`（调用方自己恢复）。
    pub(super) fn set_hidden(&mut self, id: &str, hidden: Vec<String>) -> bool {
        match self.active.as_mut() {
            Some(active) if active.id == id => {
                active.hidden = hidden;
                true
            }
            _ => false,
        }
    }

    /// 结束会话并交回它；不是当前会话返回 `None`。
    pub(super) fn finish(&mut self, id: &str) -> Option<Active> {
        if self.active.as_ref().is_some_and(|active| active.id == id) {
            return self.active.take();
        }
        None
    }

    /// 暂存结果（替换掉之前没人取的那份）。
    pub(super) fn store(&mut self, id: &str, target_label: &str, png: Vec<u8>, now: Instant) {
        self.held = Some(Held {
            id: id.to_owned(),
            target_label: target_label.to_owned(),
            png,
            stored_at: now,
        });
    }

    /// 目标窗口取结果：只给一次；调用方不对时不消费；过了 `ttl` 当作没有。
    pub(super) fn take(
        &mut self,
        caller_label: &str,
        id: &str,
        now: Instant,
        ttl: Duration,
    ) -> Result<Vec<u8>, TakeError> {
        let Some(held) = self.held.as_ref().filter(|held| held.id == id) else {
            return Err(TakeError::Gone);
        };
        if now.saturating_duration_since(held.stored_at) > ttl {
            self.held = None;
            return Err(TakeError::Gone);
        }
        if held.target_label != caller_label {
            return Err(TakeError::WrongWindow);
        }
        Ok(self.held.take().map(|held| held.png).unwrap_or_default())
    }

    /// 清掉到期没人取的结果。
    pub(super) fn expire(&mut self, now: Instant, ttl: Duration) {
        let stale = self
            .held
            .as_ref()
            .is_some_and(|held| now.saturating_duration_since(held.stored_at) > ttl);
        if stale {
            self.held = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TTL: Duration = Duration::from_secs(60);

    #[test]
    fn a_second_start_returns_the_running_session() {
        let mut book = Book::default();
        assert_eq!(book.begin("a", "main", false), Ok(()));
        assert_eq!(book.begin("b", "main", true), Err("a".to_owned()));
        assert!(book.finish("b").is_none());
        assert_eq!(
            book.finish("a").map(|active| active.id),
            Some("a".to_owned())
        );
        assert_eq!(book.begin("b", "main", true), Ok(()));
    }

    #[test]
    fn hidden_windows_stick_to_their_own_session_only() {
        let mut book = Book::default();
        book.begin("a", "main", false).unwrap();
        assert!(!book.set_hidden("b", vec!["main".to_owned()]));
        assert!(book.set_hidden("a", vec!["main".to_owned()]));
        assert_eq!(book.finish("a").unwrap().hidden, vec!["main".to_owned()]);
    }

    #[test]
    fn the_result_goes_to_its_target_once() {
        let mut book = Book::default();
        let now = Instant::now();
        book.store("a", "main", vec![1, 2, 3], now);
        assert_eq!(
            book.take("workspace-1", "a", now, TTL),
            Err(TakeError::WrongWindow)
        );
        assert_eq!(book.take("main", "b", now, TTL), Err(TakeError::Gone));
        assert_eq!(book.take("main", "a", now, TTL), Ok(vec![1, 2, 3]));
        assert_eq!(book.take("main", "a", now, TTL), Err(TakeError::Gone));
    }

    #[test]
    fn an_expired_result_is_gone() {
        let mut book = Book::default();
        let then = Instant::now();
        book.store("a", "main", vec![1], then);
        let later = then + TTL + Duration::from_secs(1);
        assert_eq!(book.take("main", "a", later, TTL), Err(TakeError::Gone));

        book.store("b", "main", vec![2], then);
        book.expire(then + TTL, TTL);
        assert_eq!(book.take("main", "b", then, TTL), Ok(vec![2]));
        book.store("c", "main", vec![3], then);
        book.expire(later, TTL);
        assert_eq!(book.take("main", "c", then, TTL), Err(TakeError::Gone));
    }
}
