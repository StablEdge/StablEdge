//! 授权浮层里「在这里运行」那一步（支6b C10、K-CLIINIT，见 `oauth::RunStep`）：命令整行显示
//! （按格硬切，能复制），下面是上一次跑的结果。

use ratatui::text::{Line, Span};

use super::{chunks, View, DEVICE_TITLE_KEY, RUN_HINT_KEY};
use crate::i18n::{t, tf};
use crate::oauth::{OAuthPanel, RunNote, RunStep};
use crate::theme::{Theme, Tone};

const SETUP_TITLE_KEY: &str = "tui:oauth.setup.title";
const SETUP_HINT_KEY: &str = "tui:oauth.setup.hint";
/// 初始化不能在这里跑：用户自己跑完按 Enter。
const SETUP_CONTINUE_KEY: &str = "tui:oauth.setup.continue";
const RUN_HERE_HINT_KEY: &str = "tui:oauth.runHere.hint";
const NOT_YET_KEY: &str = "tui:oauth.runHere.notYet";
const FAILED_KEY: &str = "tui:oauth.runHere.failed";

pub(super) fn title_key(step: &RunStep) -> &'static str {
    if step.setup {
        SETUP_TITLE_KEY
    } else {
        DEVICE_TITLE_KEY
    }
}

pub(super) fn hints(step: &RunStep) -> Vec<(String, String)> {
    let pair = |k: &str, d: &str| (k.to_owned(), t(d));
    let close = pair("Esc", "tui:common.keys.close");
    if step.can_run() {
        vec![pair("Enter", "tui:oauth.hint.runHere"), close]
    } else if step.setup {
        vec![pair("Enter", "tui:oauth.hint.continueLogin"), close]
    } else {
        vec![close]
    }
}

pub(super) fn lines(view: &mut View, theme: &Theme, panel: &OAuthPanel, step: &RunStep) {
    if step.setup {
        view.text(theme, &t(SETUP_HINT_KEY), Tone::Muted);
    }
    let intro = if step.can_run() {
        RUN_HERE_HINT_KEY
    } else {
        RUN_HINT_KEY
    };
    view.text(theme, &t(intro), Tone::Muted);
    view.blank();
    let style = theme.bold(Tone::Accent);
    view.lines.extend(
        chunks(&step.command_line, view.w)
            .into_iter()
            .map(|row| Line::from(Span::styled(row, style))),
    );
    view.blank();
    match &step.note {
        RunNote::NotYet => view.text(theme, &t(NOT_YET_KEY), Tone::Warning),
        RunNote::Failed(reason) => {
            view.text(theme, &tf(FAILED_KEY, &[("reason", reason)]), Tone::Danger);
        }
        RunNote::Ready if step.setup && !step.can_run() => {
            view.text(theme, &t(SETUP_CONTINUE_KEY), Tone::Subtle);
        }
        RunNote::Ready => {}
    }
    view.error(theme, panel);
}
