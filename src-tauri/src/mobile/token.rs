//! 二维码里的一次性配对令牌。
//!
//! 规则（docs/手机随行配对方案.md §3、§8）：
//! * 32 字节随机数，只在内存里，桌面重启即全部失效；
//! * **不限时**：一直有效，直到用户手动刷新、关掉二维码或有手机配对成功（面板随即换新码）；
//!   `e` 取十年后，且每张码的 exp 唯一——中转入场按 exp 认码（`relay/control.rs::decide`）；
//! * 同一时刻只有**一个**有效令牌，换新码即作废旧码；
//! * **猜错即作废**：拿错令牌来过一次，当前令牌就作废；
//! * 拿对令牌来的进入**待确认**（[`PairingTokens::hold`]）：这期间同一令牌再来一律拒绝，
//!   本机用户允许才核销（[`PairingTokens::release`]），拒绝或超时令牌恢复可用——允许之前
//!   不签发任何凭据，也不让一次误点的拒绝把用户自己的码废掉。
//! * **短码令牌**（v3 `m=lan`，docs/手机随行-B1短配对码-iOS实现.md §1）：同一个令牌的前 16 字节单独
//!   做 base64url。只有用 [`PairingTokens::issue_short`] 签的码（本次出码生成了短码）才认它，
//!   完整值照认；两种写法共用一个槽位，猜错作废、待确认、核销的规则不变。
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;

/// 配对码的 `e`：取十年后当作「不过期」。中转只接受 exp ≤ 4102444800（`relay::constants::PAIR_EXP_MAX_SECS`）。
pub const PAIR_CODE_NO_EXPIRY_SECS: i64 = 10 * 365 * 24 * 60 * 60;
const TOKEN_BYTES: usize = 32;
/// 短码里的令牌前缀长度（字节），与指纹前缀同长（B1 文档 §1、§7）。
pub const SHORT_PREFIX_BYTES: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IssuedToken {
    pub token: String,
    /// 令牌前 [`SHORT_PREFIX_BYTES`] 字节的 base64url（22 字符）。不是 `token` 的字符串前缀。
    pub short_token: String,
    /// Unix 秒。
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenRejection {
    /// 当前没有有效令牌（从没发过、已作废或已被用过）。
    NoneActive,
    Expired,
    Mismatch,
    /// 已有一台手机拿着它在等本机确认。
    Busy,
}

struct Slot {
    issued: IssuedToken,
    /// 每张码一个编号：确认期间刷新了码，迟到的 release 不能动新码。
    generation: u64,
    held: bool,
    /// 本张码出过短码：只有这时才认 `short_token`。
    short_accepted: bool,
}

#[derive(Default)]
pub struct PairingTokens {
    active: Option<Slot>,
    next_generation: u64,
    /// 上一张码的 exp：同一秒内连刷也要 +1，旧码的中转票据才不会被当成新码放行。
    last_exp: i64,
}

impl PairingTokens {
    /// 签发新令牌（只认完整值）；旧令牌随之作废。
    pub fn issue(&mut self, now: i64) -> IssuedToken {
        self.issue_with(now, false)
    }

    /// 签发新令牌，完整值和短码前缀都认；本次出码生成了短码时用。
    pub fn issue_short(&mut self, now: i64) -> IssuedToken {
        self.issue_with(now, true)
    }

    fn issue_with(&mut self, now: i64, short_accepted: bool) -> IssuedToken {
        let mut bytes = [0u8; TOKEN_BYTES];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        let expires_at = (now + PAIR_CODE_NO_EXPIRY_SECS).max(self.last_exp + 1);
        self.last_exp = expires_at;
        let issued = IssuedToken {
            token: URL_SAFE_NO_PAD.encode(bytes),
            short_token: URL_SAFE_NO_PAD.encode(&bytes[..SHORT_PREFIX_BYTES]),
            expires_at,
        };
        self.next_generation += 1;
        self.active = Some(Slot {
            issued: issued.clone(),
            generation: self.next_generation,
            held: false,
            short_accepted,
        });
        issued
    }

    /// 作废当前令牌（关掉二维码时）。
    pub fn revoke(&mut self) {
        self.active = None;
    }

    /// 当前码（含待确认中的）；监听器据此判断是否还要开着。
    pub fn active(&self, now: i64) -> Option<&IssuedToken> {
        self.active
            .as_ref()
            .map(|slot| &slot.issued)
            .filter(|token| token.expires_at > now)
    }

    /// 中转入场门槛用：可供配对的码的 exp（秒）。待确认期间不放第二台进来。
    pub fn offered_exp(&self, now: i64) -> Option<i64> {
        self.active
            .as_ref()
            .filter(|slot| !slot.held && slot.issued.expires_at > now)
            .map(|slot| slot.issued.expires_at)
    }

    /// 出示令牌：对了进入待确认并返回编号；错了或过期，当前令牌作废。
    pub fn hold(&mut self, presented: &str, now: i64) -> Result<u64, TokenRejection> {
        let Some(slot) = self.active.as_mut() else {
            return Err(TokenRejection::NoneActive);
        };
        if slot.held {
            return Err(TokenRejection::Busy);
        }
        if slot.issued.expires_at <= now {
            self.active = None;
            return Err(TokenRejection::Expired);
        }
        if !slot.matches(presented) {
            self.active = None;
            return Err(TokenRejection::Mismatch);
        }
        slot.held = true;
        Ok(slot.generation)
    }

    /// 本机用户的决定：允许即核销，拒绝 / 超时恢复可用。码已换新时什么也不做。
    pub fn release(&mut self, generation: u64, allowed: bool) {
        if self
            .active
            .as_ref()
            .is_none_or(|slot| slot.generation != generation)
        {
            return;
        }
        if allowed {
            self.active = None;
        } else if let Some(slot) = self.active.as_mut() {
            slot.held = false;
        }
    }

    /// 出示并立即核销（等价于 hold + 允许）。线上配对一律走 hold / release。
    #[cfg(test)]
    pub fn consume(&mut self, presented: &str, now: i64) -> Result<(), TokenRejection> {
        let generation = self.hold(presented, now)?;
        self.release(generation, true);
        Ok(())
    }
}

impl Slot {
    /// 两种写法都比完再合并，不提前短路。长度不同（43 / 22），比的是哪一种本来就公开。
    fn matches(&self, presented: &str) -> bool {
        let full = constant_time_eq(self.issued.token.as_bytes(), presented.as_bytes());
        let short = self.short_accepted
            & constant_time_eq(self.issued.short_token.as_bytes(), presented.as_bytes());
        full | short
    }
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
#[path = "token_tests.rs"]
mod tests;
