//! 两块面板的接线：命令打开面板、按键的结果 → 宿主 `data_recovery.*` / `account.reset_data.*`、
//! 结果交回面板。调宿主的时候面板已从 `overlay` 里取出，调完放回去（同 `git_panel::app`）。

use crossterm::event::KeyEvent;

use super::{AccountDataOverlay, Action, After, Call, RECOVER_COMMAND, RESET_COMMAND};
use crate::app::{App, Overlay};
use crate::i18n::t;
use crate::protocol::host_info::{ACCOUNT_RESET_DATA, DATA_RECOVERY};

impl App {
    /// 命令表的入口（命令表已按能力位过滤；宿主中途变了由打开时提示不可用）。
    pub fn account_data_command(&mut self, name: &str, _args: &str) {
        match name {
            RECOVER_COMMAND => self.recover_open(),
            RESET_COMMAND => self.reset_data_open(),
            _ => {}
        }
    }

    /// `/recover`：先扫一次本机属于当前账号的旧目录。
    pub fn recover_open(&mut self) {
        if !self.host.lists(DATA_RECOVERY) {
            return self.flash(t("tui:dataRecovery.unavailable"));
        }
        self.open_account_data(AccountDataOverlay::Recover(Box::default()));
    }

    /// `/reset-data`：先拉一次重置计划（只有纯终端宿主有）。
    pub fn reset_data_open(&mut self) {
        if !self.host.lists(ACCOUNT_RESET_DATA) {
            return self.flash(t("tui:resetData.unavailable"));
        }
        self.open_account_data(AccountDataOverlay::Reset(Box::default()));
    }

    /// 先拉一次数据再开（拉失败也开，出错说明写在面板顶上）。
    fn open_account_data(&mut self, mut panel: AccountDataOverlay) {
        let first = panel.reload();
        self.run_account_data(&mut panel, first);
        self.overlay = Some(Overlay::AccountData(Box::new(panel)));
    }

    /// 面板开着时的按键（面板已从 `overlay` 里取出，留着就放回去）。
    pub(crate) fn account_data_key(&mut self, mut panel: Box<AccountDataOverlay>, key: KeyEvent) {
        match panel.key(key.code) {
            Action::Stay => {}
            Action::Close => return,
            Action::Call(call) => self.run_account_data(&mut panel, call),
        }
        self.overlay = Some(Overlay::AccountData(panel));
    }

    /// 发一次调用；面板要接着调（批准完执行、计划过期重拉）就接着发。
    fn run_account_data(&mut self, panel: &mut AccountDataOverlay, call: Call) {
        let mut next = Some(call);
        while let Some(Call { method, params }) = next.take() {
            next = match self.call(method, params) {
                Ok(result) => match panel.accept(method, &result) {
                    After::Nothing => None,
                    After::Call(call) => Some(call),
                    After::Notice(text) => {
                        self.flash(text);
                        None
                    }
                },
                Err(error) => panel.fail(&error),
            };
        }
    }
}
