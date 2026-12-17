//! 断线与自动重连（从 `app/mod.rs` 拆出）：宿主那头断了先标断线、提示正在重连，后台线程
//! （[`crate::reconnect`]）连上以后换上新连接，按新的 `hello` 和登录态接着用。

use super::{App, Screen};
#[cfg(not(feature = "me"))]
use crate::auth_sync::AuthAction;
use crate::i18n::t;
use crate::msg::Reconnect;
use crate::reconnect::{self, Plan};
use crate::startup::Connected;
use crate::transcript::Block;

/// 启动时有没有加 `--no-spawn`（宿主只把宿主来源传进来，这里按同一份命令行再看一次）。
fn spawn_allowed() -> bool {
    matches!(crate::Cli::parse(std::env::args().skip(1)), crate::Cli::Run(options) if options.spawn)
}

impl App {
    /// 断线时输入框 / 回车给的提示：在重连就说在重连，重连放弃了才让用户重开。
    pub fn disconnected_hint(&self) -> String {
        if self.reconnecting {
            t("tui:chat.reconnect.waiting")
        } else {
            t!("tui:chat.disconnectedHint")
        }
    }

    /// 标成断线：清掉跟着连接走的东西（这一轮、卡片、专注），对话流里记一条。
    /// 已经断了、或者还没连上过（启动屏）时返回 `false`。
    fn mark_disconnected(&mut self, message: String) -> bool {
        if self.disconnected || self.bridge.is_none() {
            return false;
        }
        self.disconnected = true;
        // 宿主那头会中止本连接起的一轮；断线前排的话留着，重连后接着发。
        self.turn = None;
        self.prompts.clear();
        self.focus.reset();
        self.oauth_interrupted();
        // 断开期间的开始 / 结束都收不到：侧栏的在跑 / 未读作废。
        self.sidebar.clear_marks();
        self.transcript.push(Block::Error {
            title: t!("tui:common.disconnected"),
            message,
        });
        true
    }

    /// 主循环自己收不到消息了（通道断、键盘读不了）：不重连。
    pub(super) fn on_disconnected(&mut self) {
        self.mark_disconnected(t!("tui:chat.disconnectedDetail"));
    }

    /// 宿主那头断了：标断线并在后台重连。
    pub(super) fn on_bridge_closed(&mut self) {
        if !self.mark_disconnected(t("tui:chat.reconnect.waiting")) {
            return;
        }
        // 登录页看不到对话流里的那条：卡片上也说一声（状态栏同时变成「已断开」）。
        #[cfg(not(feature = "me"))]
        if let Screen::Login(form) = &mut self.screen {
            form.error = Some(t!("tui:common.disconnected"));
        }
        let plan = reconnect::plan(
            self.fallback,
            spawn_allowed(),
            crate::bridge::external_host_available(),
        );
        if plan == Plan::WaitOnly {
            self.warn(t("tui:chat.reconnect.noHost"));
        }
        self.reconnecting = true;
        reconnect::spawn(plan, self.tx());
    }

    pub(super) fn on_reconnect(&mut self, outcome: Reconnect) {
        self.reconnecting = false;
        match outcome {
            Reconnect::Done(connected) => self.on_reconnected(*connected),
            Reconnect::Failed(reason) => self.transcript.push(Block::Error {
                title: t!("tui:common.disconnected"),
                message: reason,
            }),
        }
    }

    fn on_reconnected(&mut self, connected: Connected) {
        let Connected {
            mut bridge,
            hello,
            auth,
            waited_restore,
        } = connected;
        if let Some(old) = &self.bridge {
            bridge.carry_ids(old);
        }
        if let Err(reason) = bridge.spawn_reader(self.tx()) {
            return self.on_reconnect(Reconnect::Failed(reason));
        }
        self.bridge = Some(bridge);
        self.disconnected = false;
        self.sidebar.clear_marks();
        self.apply_hello(&hello);
        #[cfg(not(feature = "me"))]
        if let Screen::Login(form) = &mut self.screen {
            form.waited_restore = waited_restore;
            form.error = None;
        }
        // 新宿主上的登录态可能和断线前不同（没恢复上、换了人）：和 `auth_changed` 同一套处理。
        #[cfg(not(feature = "me"))]
        let same = self.on_auth_changed(&auth) == AuthAction::Same;
        // StablEdge Me 没有账号：还是原来那个本机身份。
        #[cfg(feature = "me")]
        let same = {
            let _ = (auth, waited_restore);
            true
        };
        if !matches!(self.screen, Screen::Chat) {
            return;
        }
        if same {
            // 同一个账号：补上断开期间别处的改动（重拉消息会清屏，所以提示放在后面）。
            self.refresh_workspaces();
            self.reload_current_messages();
            self.refresh_model();
            self.refresh_mobile();
        }
        self.notice(t("tui:chat.reconnect.done"));
        // 接着发断线前排着的话（换了账号时 `on_auth_changed` 已经清掉了）。
        if self.turn.is_none() {
            if let Some(next) = self.queued.pop_front() {
                self.submit(next);
            }
        }
    }
}
