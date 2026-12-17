//! 三块面板（`/issues`、`/questions`、`/allowlist`）共用的小交互：同一时刻最多开着一个确认或一个输入。
//! 输入框和确认行本身沿用 `sync_panels::form`；这里只把「先问交互、没开着再看列表按键」收成一处。

use crossterm::event::KeyCode;
use serde_json::Value;

use crate::sync_panels::form::{confirm_hints, form_hints, Form, FormStep, Pending, PendingStep};
use crate::sync_panels::{Action, Request, Then};
use crate::theme::Tone;

/// 开着的交互；`E` 是输入交出后要做什么。
pub enum Prompt<E> {
    Confirm(Pending),
    Form(Form, E),
}

/// 按键交给交互之后的结果。
pub enum Step<E> {
    /// 没有交互开着：按键归列表。
    Idle,
    /// 交互收下了按键。
    Handled(Action),
    /// 输入填完了。
    Submit(Vec<String>, E),
}

/// 先问开着的交互（确认：Enter / Y 照发，Esc / N 作罢；输入：Esc 作罢，最后一步 Enter 交出）。
pub fn prompt_key<E>(prompt: &mut Option<Prompt<E>>, code: KeyCode) -> Step<E> {
    match prompt.take() {
        None => Step::Idle,
        Some(Prompt::Confirm(pending)) => match Pending::key(code) {
            PendingStep::Confirm => Step::Handled(Action::Call(pending.request)),
            PendingStep::Cancel => Step::Handled(Action::Stay),
            PendingStep::Stay => {
                *prompt = Some(Prompt::Confirm(pending));
                Step::Handled(Action::Stay)
            }
        },
        Some(Prompt::Form(mut form, edit)) => match form.key(code) {
            FormStep::Stay => {
                *prompt = Some(Prompt::Form(form, edit));
                Step::Handled(Action::Stay)
            }
            FormStep::Cancel => Step::Handled(Action::Stay),
            FormStep::Done(values) => Step::Submit(values, edit),
        },
    }
}

/// 列表下方的确认 / 输入区；没有交互时为空。
pub fn prompt_footer<E>(prompt: &Option<Prompt<E>>) -> Option<Vec<(String, Tone)>> {
    match prompt {
        Some(Prompt::Confirm(pending)) => Some(pending.footer()),
        Some(Prompt::Form(form, _)) => Some(form.footer()),
        None => None,
    }
}

/// 交互开着时的按键说明。
pub fn prompt_hints<E>(prompt: &Option<Prompt<E>>) -> Option<Vec<(String, String)>> {
    match prompt {
        Some(Prompt::Confirm(_)) => Some(confirm_hints()),
        Some(Prompt::Form(..)) => Some(form_hints()),
        None => None,
    }
}

/// 一步输入（无初值）。
pub fn ask<E>(label_key: &str, edit: E) -> Prompt<E> {
    Prompt::Form(Form::single(crate::i18n::t(label_key), ""), edit)
}

/// 先确认再发的写操作（`params` 里已带 `confirm: true`）。
pub fn confirm<E>(
    text: String,
    method: &'static str,
    params: Value,
    done: &'static str,
) -> Prompt<E> {
    Prompt::Confirm(Pending {
        text,
        request: write(method, params, done),
    })
}

/// 一次普通写操作：成功提示 `done`，重拉。
pub fn write(method: &'static str, params: Value, done: &'static str) -> Request {
    Request {
        method,
        params,
        done,
        then: Then::Reload,
    }
}

/// 按键说明：键、语言键。
pub fn pairs(keys: &[(&str, &str)]) -> Vec<(String, String)> {
    keys.iter()
        .map(|(k, d)| ((*k).to_owned(), (*d).to_owned()))
        .collect()
}
