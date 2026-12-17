//! 页上同一时刻最多开着的一个小交互：确认一句话，或一步输入（Key 遮蔽显示）。
//! 输入框沿用 `sync_panels::form::Form`；`A` 是交出后要做什么（各页自己的枚举）。
//! 遮蔽输入交出的值由页面用完即清零（[`zeroize::Zeroize`]）。

use crossterm::event::KeyCode;
use zeroize::Zeroize;

use crate::i18n::t;
use crate::sync_panels::form::{confirm_hints, form_hints, Form, FormStep, Pending, PendingStep};
use crate::theme::Tone;

pub enum Ask<A> {
    Confirm { text: String, then: A },
    Input { form: Form, then: A },
}

/// 按键交给交互之后的结果。
pub enum Asked<A> {
    /// 没有交互开着：按键归列表。
    Idle,
    /// 交互收下了按键（含 Esc 作罢）。
    Busy,
    Confirmed(A),
    /// 输入填完了：各步的值。
    Filled(Vec<String>, A),
}

/// 确认一句话（已取好语言）。
pub fn confirm<A>(text: String, then: A) -> Option<Ask<A>> {
    Some(Ask::Confirm { text, then })
}

/// 一步明文输入，带初值（改名、改地址时填上旧值）。
pub fn input<A>(label: String, initial: &str, then: A) -> Option<Ask<A>> {
    Some(Ask::Input {
        form: Form::single(label, initial),
        then,
    })
}

/// 一步遮蔽输入（Key）。
pub fn secret<A>(label: String, then: A) -> Option<Ask<A>> {
    Some(Ask::Input {
        form: Form::new(vec![label], true),
        then,
    })
}

pub fn ask_key<A>(slot: &mut Option<Ask<A>>, code: KeyCode) -> Asked<A> {
    match slot.take() {
        None => Asked::Idle,
        Some(Ask::Confirm { text, then }) => match Pending::key(code) {
            PendingStep::Confirm => Asked::Confirmed(then),
            PendingStep::Cancel => Asked::Busy,
            PendingStep::Stay => {
                *slot = Some(Ask::Confirm { text, then });
                Asked::Busy
            }
        },
        Some(Ask::Input { mut form, then }) => match form.key(code) {
            FormStep::Stay => {
                *slot = Some(Ask::Input { form, then });
                Asked::Busy
            }
            FormStep::Cancel => {
                form.values.iter_mut().for_each(Zeroize::zeroize);
                Asked::Busy
            }
            FormStep::Done(values) => Asked::Filled(values, then),
        },
    }
}

/// 列表下方的确认 / 输入区；没有交互时 `None`。
pub fn ask_footer<A>(slot: &Option<Ask<A>>) -> Option<Vec<(String, Tone)>> {
    match slot {
        Some(Ask::Confirm { text, .. }) => Some(vec![
            (text.clone(), Tone::Warning),
            (t("tui:syncPanels.confirmHint"), Tone::Subtle),
        ]),
        Some(Ask::Input { form, .. }) => Some(form.footer()),
        None => None,
    }
}

pub fn ask_hints<A>(slot: &Option<Ask<A>>) -> Option<Vec<(String, String)>> {
    match slot {
        Some(Ask::Confirm { .. }) => Some(confirm_hints()),
        Some(Ask::Input { .. }) => Some(form_hints()),
        None => None,
    }
}

/// 按键说明：键、语言键。
pub fn hints(keys: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = keys
        .iter()
        .map(|(k, d)| ((*k).to_owned(), (*d).to_owned()))
        .collect();
    out.extend(crate::sync_panels::form::tail_hints());
    out
}
