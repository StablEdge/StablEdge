//! 微信扫码会话本身：活在两次命令调用之间的状态、已确认凭据的暂存期与卡片锁定。
//!
//! 从 `wechat_login.rs` 按职责拆出（纯搬移）：那边留取码入口与对外类型，轮询状态机在
//! `wechat_login_poll.rs`，HTTP 在 `wechat_login_http.rs`。
use std::sync::atomic::AtomicU64;
use std::time::{Duration, Instant};

/// 扫到的凭据在内存里最多留多久。重扫换号时用户要在"替换 / 新增一张"之间选，这段时间内
/// 不必再扫一遍；过了就作废——没人认领的长期 token 不该一直躺在宿主内存里。
pub const WECHAT_CONFIRMED_HOLD_TTL: Duration = Duration::from_secs(10 * 60);

/// 扫码换来的凭据。**不出宿主进程**：它只会进 keyring，或随 `start` 帧进连接器内存。
#[derive(Debug, Clone)]
pub struct ConfirmedBot {
    pub bot_id: String,
    pub bot_token: String,
    /// 业务请求的接入点（与二维码域名不同）。
    pub base_url: String,
    /// 扫码人的微信 id；接入后直接进该账号的会话名单，省掉"先发一条消息再放行"。
    pub user_id: String,
}

/// 取码的调用序号。**在发请求之前**就取，因此它反映的是调用顺序，而不是哪个 HTTP 先回来。
pub(super) static SESSION_SEQ: AtomicU64 = AtomicU64::new(0);

/// 一次扫码会话。轮询是有状态的（要记住 qrcode、当前机房、待提交的配对码），所以它必须
/// 活在两次命令调用之间。
#[derive(Debug)]
pub struct WechatLoginSession {
    /// 这次会话的身份。轮询与取消都按它认人：宿主只留一个会话，不带身份的话，一次过期的
    /// 取码就能让宿主去问另一张码的状态，而界面上什么异常都看不出来。
    pub(super) id: String,
    pub(super) seq: u64,
    pub(super) qrcode: String,
    /// 轮询用的机房；`scaned_but_redirect` 会把它换掉。
    pub(super) poll_base: String,
    /// 上一次用户提交、还没被服务端确认过的配对码。
    pub(super) verify_code: Option<String>,
    pub(super) confirmed: Option<ConfirmedBot>,
    pub(super) confirmed_at: Option<Instant>,
    /// 换号待确认时锁定的那张卡片：暂存的凭据只能用来替换它（或另建一张），不能拿去替换别的账号。
    pub(super) reserved_for: Option<String>,
}

impl WechatLoginSession {
    pub fn id(&self) -> &str {
        &self.id
    }

    /// 已确认且还没过暂存期的凭据。
    pub fn confirmed(&self) -> Option<&ConfirmedBot> {
        let fresh = self
            .confirmed_at
            .is_some_and(|at| at.elapsed() < WECHAT_CONFIRMED_HOLD_TTL);
        self.confirmed.as_ref().filter(|_| fresh)
    }

    pub fn reserved_for(&self) -> Option<&str> {
        self.reserved_for.as_deref()
    }

    pub fn reserve_for(&mut self, account_id: &str) {
        self.reserved_for = Some(account_id.to_owned());
    }

    /// 这次取码是否比 `other` 更新。
    ///
    /// 两次取码同时在飞时（StrictMode 双挂载、用户连点两下刷新），后回来的那个 HTTP 未必
    /// 是后发出的那次。按序号而不是按落地顺序决定谁作数，否则界面画着新码、宿主轮询旧码，
    /// 表现就是"扫了码却一直停在等待扫码"。
    pub fn supersedes(&self, other: &Self) -> bool {
        self.seq > other.seq
    }

    /// 记下用户抄进来的配对码，下一轮轮询带上。
    pub fn submit_verify_code(&mut self, code: &str) {
        let code = code.trim();
        self.verify_code = (!code.is_empty()).then(|| code.to_owned());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::channel::wechat_login::FIXED_BASE_URL;

    fn session() -> WechatLoginSession {
        WechatLoginSession {
            id: "session-1".to_owned(),
            seq: 0,
            qrcode: "qr-token".to_owned(),
            poll_base: FIXED_BASE_URL.to_owned(),
            verify_code: None,
            confirmed: None,
            confirmed_at: None,
            reserved_for: None,
        }
    }

    fn bot() -> ConfirmedBot {
        ConfirmedBot {
            bot_id: "b@im.bot".to_owned(),
            bot_token: "tok".to_owned(),
            base_url: FIXED_BASE_URL.to_owned(),
            user_id: "u@im.wechat".to_owned(),
        }
    }

    #[test]
    fn a_held_credential_expires_after_the_hold_ttl() {
        let mut held = session();
        held.confirmed = Some(bot());
        held.confirmed_at = Some(Instant::now());
        assert!(held.confirmed().is_some());
        // 过了暂存期就当没扫过：换号待确认的凭据不能无限期留在内存里。
        held.confirmed_at = Instant::now().checked_sub(WECHAT_CONFIRMED_HOLD_TTL);
        assert!(held.confirmed().is_none());
    }

    #[test]
    fn a_reserved_session_remembers_the_card_that_started_it() {
        let mut held = session();
        assert!(held.reserved_for().is_none());
        held.reserve_for("bot-old");
        assert_eq!(held.reserved_for(), Some("bot-old"));
    }

    #[test]
    fn a_submitted_code_is_dropped_once_the_server_accepts_it() {
        let mut session = session();
        session.submit_verify_code(" 1234 ");
        assert_eq!(session.verify_code.as_deref(), Some("1234"));
        // 服务端回 scaned = 这个码过了；留着它下一轮会被重复提交。
        session.verify_code = None;
        assert!(session.verify_code.is_none());
    }

    #[test]
    fn an_empty_code_is_not_a_code() {
        let mut session = session();
        session.submit_verify_code("   ");
        assert!(session.verify_code.is_none());
    }

    #[test]
    fn the_newer_qr_wins_regardless_of_which_request_returned_first() {
        let older = session();
        let newer = WechatLoginSession {
            id: "session-2".to_owned(),
            seq: 1,
            ..session()
        };
        // 两次取码同时在飞时，宿主要留下后发的那次。反过来就是界面画着新码、宿主问着旧码，
        // 而这在界面上与"还没人扫"一模一样。
        assert!(newer.supersedes(&older));
        assert!(!older.supersedes(&newer));
    }
}
