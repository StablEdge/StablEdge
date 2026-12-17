//! 等这一轮结束：归约 `stream` 帧、边归约边输出，见到本轮的 `turn_end` 就结束。
//!
//! - `--timeout` 到了 / Ctrl+C：发 `turn.abort`，再等 `turn_end`（最多 [`ABORT_GRACE`]），退出码 124 / 130；
//!   中止中再按一次 Ctrl+C 立即退出。
//! - 宿主断开：退出码 4。
//! - 无人值守的宿主不会发审批卡和提问；万一来了（宿主缺陷），拒绝审批、提问答「无人在场」，不挂住。

use std::io::Write;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::output::{End, Output};
use super::{elapsed_ms, Event};
use crate::headless::client::HostFrame;
use crate::headless::codes::{self as exit, classify, exit_for};
use crate::headless::connect::Connection;
use crate::headless::stream::TurnEvent;
use crate::headless::turn::{Outcome, TurnResult, Update};
use crate::i18n::t;
use crate::protocol::{methods, scopes};

/// 发了 `turn.abort` 后最多再等多久 `turn_end`。
const ABORT_GRACE: Duration = Duration::from_secs(30);

/// `turn.abort` / `turn.approve` / `turn.answer` 的参数和卡片帧的字段（桥协议 §4.14–§4.16）。
mod fields {
    pub const STREAM_ID: &str = "stream_id";
    pub const APPROVAL_ID: &str = "approval_id";
    pub const APPROVED: &str = "approved";
    pub const TOOL_NAME: &str = "tool_name";
    pub const SCOPE: &str = "scope";
    pub const QUESTION_ID: &str = "question_id";
    pub const QUESTIONS: &str = "questions";
    pub const ID: &str = "id";
    pub const ANSWERS: &str = "answers";
    pub const SELECTED: &str = "selected";
    pub const FREE_TEXT: &str = "free_text";
}

/// 为什么中止。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Abort {
    Timeout,
    Interrupt,
}

impl Abort {
    fn exit_code(self) -> i32 {
        match self {
            Self::Timeout => exit::EXIT_TIMEOUT,
            Self::Interrupt => exit::EXIT_INTERRUPTED,
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Timeout => exit::TIMEOUT_CODE,
            Self::Interrupt => exit::INTERRUPTED_CODE,
        }
    }
}

/// 结局 → 退出码（中止的另算）。
pub(super) fn exit_code(result: &TurnResult, abort: Option<Abort>) -> i32 {
    if let Some(abort) = abort {
        return abort.exit_code();
    }
    match result.outcome {
        Some(Outcome::Completed) => exit::EXIT_SUCCESS,
        Some(Outcome::Failed) => exit_for(classify(result.code.as_deref().unwrap_or_default())),
        Some(Outcome::Aborted) | None => exit::EXIT_FAILED,
    }
}

struct Waiter<'a, O: Write, E: Write> {
    conn: &'a mut Connection<Event>,
    out: &'a mut Output<O, E>,
    stream_id: &'a str,
    result: TurnResult,
    abort: Option<Abort>,
    /// 中止后等 `turn_end` 的期限。
    grace: Option<Instant>,
}

pub(super) fn run<O: Write, E: Write>(
    conn: &mut Connection<Event>,
    out: &mut Output<O, E>,
    stream_id: &str,
    deadline: Option<Instant>,
    started: Instant,
) -> i32 {
    let mut waiter = Waiter {
        conn,
        out,
        stream_id,
        result: TurnResult::default(),
        abort: None,
        grace: None,
    };
    let ended = waiter.wait(deadline);
    let Waiter {
        out, result, abort, ..
    } = waiter;
    let mut result = result;
    if ended == Some(false) {
        let message = t("tui:exec.hostLost");
        out.end(&End::failed(
            exit::HOST_LOST_CODE,
            &message,
            elapsed_ms(started),
        ));
        return exit::EXIT_LOST;
    }
    let outcome = match (abort, result.outcome) {
        (Some(_), _) | (None, None) => Outcome::Aborted,
        (None, Some(outcome)) => outcome,
    };
    if let Some(abort) = abort {
        result.code.get_or_insert_with(|| abort.code().to_owned());
    }
    out.end(&End::of(&result, outcome, elapsed_ms(started)));
    exit_code(&result, abort)
}

impl<O: Write, E: Write> Waiter<'_, O, E> {
    /// `Some(true)` 见到了 `turn_end`；`Some(false)` 宿主断了；`None` 中止后没等到（按中止退出）。
    fn wait(&mut self, deadline: Option<Instant>) -> Option<bool> {
        loop {
            let until = self.grace.or(deadline.filter(|_| self.abort.is_none()));
            let item = match until {
                None => self.conn.pump.next(),
                Some(at) => {
                    let left = at.saturating_duration_since(Instant::now());
                    match self.conn.pump.next_within(left) {
                        Ok(item) => Some(item),
                        Err(true) if self.grace.is_some() => return None,
                        Err(true) => {
                            self.abort(Abort::Timeout);
                            continue;
                        }
                        Err(false) => None,
                    }
                }
            };
            let Some(item) = item else {
                return Some(false);
            };
            match item {
                Event::Interrupt if self.abort.is_some() => {
                    self.abort = Some(Abort::Interrupt);
                    return None;
                }
                Event::Interrupt => self.abort(Abort::Interrupt),
                Event::Host(HostFrame::Closed { .. }) => return Some(false),
                Event::Host(HostFrame::Reply { .. }) => {}
                Event::Host(HostFrame::Event { name, data }) => {
                    if self.on_event(&name, &data) {
                        return Some(true);
                    }
                }
            }
        }
    }

    /// 处理一条推送；是本轮的 `turn_end` 时返回 `true`。
    fn on_event(&mut self, name: &str, data: &Value) -> bool {
        let Some((stream_id, event)) = TurnEvent::parse(name, data) else {
            return false;
        };
        if stream_id != self.stream_id {
            return false;
        }
        match event {
            TurnEvent::End(end) => {
                self.result.finish(&end);
                true
            }
            TurnEvent::Frame(frame) => {
                for update in self.result.apply(&frame) {
                    self.answer_nobody(&update);
                    self.out.update(&update);
                }
                false
            }
        }
    }

    fn abort(&mut self, why: Abort) {
        self.abort = Some(why);
        self.grace = Some(Instant::now() + ABORT_GRACE);
        let params = json!({ fields::STREAM_ID: self.stream_id });
        let _ = self.conn.client.send(methods::TURN_ABORT, params);
        let key = match why {
            Abort::Timeout => "tui:exec.timedOut",
            Abort::Interrupt => "tui:exec.interrupted",
        };
        self.out.note(&t(key));
    }

    /// 审批卡拒绝、提问答「无人在场」（应答不等，回来的 `Reply` 在主循环里丢掉）。
    fn answer_nobody(&mut self, update: &Update) {
        match update {
            Update::Permission(frame) => {
                let params = json!({
                    fields::APPROVAL_ID: frame[fields::APPROVAL_ID],
                    fields::APPROVED: false,
                    fields::TOOL_NAME: frame[fields::TOOL_NAME],
                    fields::SCOPE: scopes::ONCE,
                });
                let _ = self.conn.client.send(methods::TURN_APPROVE, params);
            }
            Update::Question(frame) => {
                let note = t("tui:exec.nobodyToAnswer");
                let answer = |question: &Value| {
                    json!({
                        fields::QUESTION_ID: question[fields::ID],
                        fields::SELECTED: [],
                        fields::FREE_TEXT: note,
                    })
                };
                let answers: Vec<Value> = frame[fields::QUESTIONS]
                    .as_array()
                    .map(|list| list.iter().map(answer).collect())
                    .unwrap_or_default();
                let params = json!({
                    fields::QUESTION_ID: frame[fields::QUESTION_ID],
                    fields::ANSWERS: answers,
                });
                let _ = self.conn.client.send(methods::TURN_ANSWER, params);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
#[path = "wait_tests.rs"]
mod tests;
