//! `/forge-token` 调宿主（从 `forge_token.rs` 拆出）：拿令牌创建页地址 →（http 主机再确认一次）→ 登记。
//!
//! 浮层调宿主时一直留在 `overlay` 里（同 `app/oauth.rs`）：等应答时断线会把它关掉，
//! 调完按 `Stage::Token` 认回来，认不出就什么都不做。

use zeroize::Zeroizing;

use super::{parse_args, parse_connected, TokenForm};
use crate::app::{App, Overlay};
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::oauth::{failure_text, Domain, OAuthPanel, Stage};
use crate::protocol::account::{codes, methods};
use crate::protocol::host_info::FORGE_TOKEN;
use crate::transcript::Block;

const USAGE_KEY: &str = "tui:forgeToken.usage";
const UNSUPPORTED_KEY: &str = "tui:oauth.forge.unsupported";
const CONNECTED_KEY: &str = "tui:forgeToken.connected";
const MISSING_KEY: &str = "tui:forgeToken.missingScopes";
const BAD_REPLY_KEY: &str = "tui:oauth.badReply";
const FAILED_TITLE_KEY: &str = "tui:oauth.failedTitle";

impl App {
    fn token_form(&mut self) -> Option<&mut TokenForm> {
        match self.overlay.as_mut() {
            Some(Overlay::OAuth(panel)) => match &mut panel.stage {
                Stage::Token(form) => Some(form),
                _ => None,
            },
            _ => None,
        }
    }

    fn token_error(&mut self, error: Option<String>) {
        if let Some(Overlay::OAuth(panel)) = self.overlay.as_mut() {
            panel.error = error;
        }
    }

    /// 拿不到地址（平台不认识、主机不合法等）：关浮层，在对话流里说原因。
    fn token_failed(&mut self, error: &RemoteError) {
        self.overlay = None;
        self.transcript.push(Block::Error {
            title: t(FAILED_TITLE_KEY),
            message: failure_text(error),
        });
    }

    /// `/forge-token <平台> [主机]`：只在宿主报了 `forge.token` 时列出（命令表的可见性另管）。
    pub(crate) fn forge_token(&mut self, args: &str) {
        if !self.host.has(FORGE_TOKEN) {
            return self.flash(t(UNSUPPORTED_KEY));
        }
        let Some((platform, host)) = parse_args(args) else {
            return self.flash(t(USAGE_KEY));
        };
        let form = Box::new(TokenForm::new(&platform, &host));
        let panel = OAuthPanel::new(Domain::Forge, &host, &platform, Stage::Token(form));
        self.overlay = Some(Overlay::OAuth(Box::new(panel)));
        self.token_url();
    }

    /// 拿令牌创建页地址。主机走 http 时宿主回 `FORGE_INSECURE_HOST`：留在浮层里等用户再确认。
    fn token_url(&mut self) {
        let Some(form) = self.token_form() else {
            return;
        };
        form.connecting = true;
        let params = form.url_params();
        let reply = self.call(methods::FORGE_TOKEN_URL, params);
        let Some(form) = self.token_form() else {
            return;
        };
        form.connecting = false;
        match reply {
            Ok(v) if form.apply_url(&v) => self.token_error(None),
            Ok(_) => {
                self.overlay = None;
                self.warn(t(BAD_REPLY_KEY));
            }
            Err(e) if e.code == codes::FORGE_INSECURE_HOST && !form.allow_insecure => {
                form.confirm_insecure = true;
                self.token_error(None);
            }
            Err(e) => self.token_failed(&e),
        }
    }

    /// 用户确认了明文传输：带 `allow_insecure_http` 重拿地址，之后登记也带上。
    pub(crate) fn token_insecure_ok(&mut self) {
        if let Some(form) = self.token_form() {
            form.allow_insecure = true;
        }
        self.token_url();
    }

    /// 登记令牌。成了关浮层、说连上了谁（缺权限黄字提示，不阻断）；不成留在浮层里重粘。
    pub(crate) fn token_add(&mut self, token: Zeroizing<String>) {
        let Some(form) = self.token_form() else {
            return;
        };
        form.connecting = true;
        let params = form.add_params(&token);
        drop(token);
        let reply = self.call(methods::FORGE_ACCOUNT_ADD, params);
        let Some(form) = self.token_form() else {
            return;
        };
        form.connecting = false;
        match reply {
            Ok(v) => {
                self.overlay = None;
                let Some(done) = parse_connected(&v) else {
                    return self.warn(t(BAD_REPLY_KEY));
                };
                let who = [
                    ("login", done.login.as_str()),
                    ("host", done.host.as_str()),
                    ("mask", done.mask.as_str()),
                ];
                self.notice(tf(CONNECTED_KEY, &who));
                if !done.missing_scopes.is_empty() {
                    self.warn(tf(MISSING_KEY, &[("scopes", &done.missing_scopes)]));
                }
            }
            Err(e) if e.code == codes::FORGE_INSECURE_HOST && !form.allow_insecure => {
                form.confirm_insecure = true;
                self.token_error(None);
            }
            Err(e) => self.token_error(Some(failure_text(&e))),
        }
    }
}
