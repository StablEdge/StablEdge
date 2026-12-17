//! 与图形版共用的界面偏好（宿主 `tui_bridge/ui_prefs.rs`，常量在 `protocol::ui_prefs`）。
//!
//! 现在只有「展开所有执行过程」：`hello.host.ui_prefs` 与 `ui_prefs_changed` 推送定工具组的默认
//! 展开状态（`Transcript::set_expand_default`，已显示的历史轮一并改）；Ctrl+O 只临时切换，不写偏好。
//! `/settings expand [on|off]` 让宿主写偏好（宿主列了 `settings.ui_prefs` 才可切），宿主随后广播给所有终端。
//! 界面语言的推送也从这里转（[`App::on_pref_push`]），两类偏好推送挨在一起。

use serde_json::{json, Value};

use super::App;
use crate::i18n::t;
use crate::protocol::events;
use crate::protocol::ui_prefs::{
    CAPABILITY, EXPAND_PROCESS_FOLDS, HELLO_HOST, KEY_PARAM, UI_PREFS, UI_PREFS_CHANGED,
    UI_PREF_SET, VALUE_PARAM,
};
use crate::transcript::Block;

/// `/settings` 的子命令：`/settings expand [on|off]`（不带开关时切换）。
pub(crate) const EXPAND_ARG: &str = "expand";
const ON_ARG: &str = "on";
const OFF_ARG: &str = "off";

/// 快照、推送或应答里的开关；字段缺失或不是布尔（老宿主）按关。
pub(crate) fn expand_of(data: &Value) -> bool {
    data.get(EXPAND_PROCESS_FOLDS)
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// `hello` 应答里的开关（`host.ui_prefs.expand_process_folds`）。
pub(crate) fn expand_from_hello(hello: &Value) -> bool {
    expand_of(&hello[HELLO_HOST][UI_PREFS])
}

/// 宿主推来的偏好类事件（界面语言、界面偏好）归不归 [`App::on_pref_push`]。
pub(crate) fn is_pref_push(name: &str) -> bool {
    name == events::UI_LOCALE_CHANGED || name == UI_PREFS_CHANGED
}

/// `/settings` 的参数是不是 `expand …`（不分大小写）：是就返回后面的部分。
pub(crate) fn expand_args(args: &str) -> Option<&str> {
    let args = args.trim();
    let (head, rest) = args.split_once(char::is_whitespace).unwrap_or((args, ""));
    head.eq_ignore_ascii_case(EXPAND_ARG).then_some(rest.trim())
}

/// `expand` 后面的开关 → 要写的值：空是切换；`on` / `off`（不分大小写）；认不出 `None`。
pub(crate) fn parse_switch(arg: &str, current: bool) -> Option<bool> {
    let arg = arg.trim();
    if arg.is_empty() {
        Some(!current)
    } else if arg.eq_ignore_ascii_case(ON_ARG) {
        Some(true)
    } else if arg.eq_ignore_ascii_case(OFF_ARG) {
        Some(false)
    } else {
        None
    }
}

fn state_label(on: bool) -> String {
    t(if on {
        "tui:settings.expandFolds.on"
    } else {
        "tui:settings.expandFolds.off"
    })
}

impl App {
    /// 宿主推来的偏好类事件（`turn.rs` 的 `on_event` 按 [`is_pref_push`] 转来）。
    pub(super) fn on_pref_push(&mut self, name: &str, data: &Value) {
        if name == UI_PREFS_CHANGED {
            self.transcript.set_expand_default(expand_of(data));
        } else {
            crate::handshake::apply_ui_locale(data);
        }
    }

    /// `hello` 应答（启动、断线重连）：按宿主的偏好定工具组默认展不展开；老宿主没有按关。
    pub(super) fn apply_hello_ui_prefs(&mut self, hello: &Value) {
        self.transcript.set_expand_default(expand_from_hello(hello));
    }

    /// `/settings` 末尾「终端里可以改」一段：现在的开关和怎么切；宿主没列能力时说去图形版改。
    pub(crate) fn ui_prefs_section(&mut self) {
        self.transcript
            .push(Block::Divider(t("tui:settings.group.terminal")));
        let line = if self.host.lists(CAPABILITY) {
            t!(
                "tui:settings.expandFolds.line",
                state = state_label(self.transcript.expand_groups)
            )
        } else {
            t("tui:settings.expandFolds.unsupported")
        };
        self.notice(line);
    }

    /// `/settings expand [on|off]`：让宿主写偏好（与图形版共用）；成功后先按应答改上，宿主随后还会推
    /// `ui_prefs_changed`（同值不再动已有的组）。失败给提示，本地不改。
    pub(crate) fn expand_folds_command(&mut self, arg: &str) {
        if !self.host.lists(CAPABILITY) {
            return self.flash(t("tui:settings.expandFolds.unsupported"));
        }
        let Some(on) = parse_switch(arg, self.transcript.expand_groups) else {
            return self.flash(t("tui:settings.expandFolds.usage"));
        };
        let params = json!({ KEY_PARAM: EXPAND_PROCESS_FOLDS, VALUE_PARAM: on });
        match self.call(UI_PREF_SET, params) {
            Ok(reply) => {
                let applied = reply
                    .get(EXPAND_PROCESS_FOLDS)
                    .and_then(Value::as_bool)
                    .unwrap_or(on);
                self.transcript.set_expand_default(applied);
                self.notice(t!(
                    "tui:settings.expandFolds.changed",
                    state = state_label(applied)
                ));
            }
            Err(error) => self.fail(&error),
        }
    }
}

#[cfg(test)]
#[path = "ui_prefs_tests.rs"]
mod tests;
