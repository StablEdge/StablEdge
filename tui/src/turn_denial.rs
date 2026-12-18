//! 一轮被后台拒绝时终端怎么说（Q-305 对齐稿 §6、§7）：DAB 在流开始前就回 402 / 403，sidecar 把码放进
//! 对话流 `error` 帧的 `code`（`python/app/llm/proxy/errors.py`），宿主桥原样转来。
//!
//! 个人账号的几种拒绝（对话没开放、余额不足、未实名、没有可用模型、账号不可用、要先改密码）和图形版
//! 同一套说法；其余码照旧显示帧里的原文。码与 DAB 同名，登记在 `docs/error-codes.md`。

use serde_json::Value;

#[cfg(not(feature = "me"))]
use crate::app::{App, Screen};
use crate::i18n::t;

/// 对话流拒绝码（只列终端要换说法的）。
pub mod codes {
    /// 带图的请求被核心或上游拒绝，不能从普通 400 推断。
    pub const IMAGE_REQUEST_REJECTED: &str = "IMAGE_REQUEST_REJECTED";
    /// 403：后台还没放开个人账号对话（`DAB_CHAT_PERSONAL_ENABLED` 关着）。
    pub const PERSONAL_CHAT_NOT_ENABLED: &str = "PERSONAL_CHAT_NOT_ENABLED";
    /// 402：个人余额不足；帧里可能带 `personal_balance`。
    pub const PERSONAL_BALANCE_INSUFFICIENT: &str = "PERSONAL_BALANCE_INSUFFICIENT";
    /// 403：个人账号还没实名。
    pub const REAL_NAME_REQUIRED: &str = "REAL_NAME_REQUIRED";
    /// 403：账号一个能用的模型都没有。
    pub const NO_AVAILABLE_MODELS: &str = "NO_AVAILABLE_MODELS";
    /// 403：账号停用等（带 `reason`，终端只说通用句）。
    pub const USER_NOT_USABLE: &str = "USER_NOT_USABLE";
    /// 403：令牌里没有可用的用户身份。
    pub const USER_IDENTITY_REQUIRED: &str = "USER_IDENTITY_REQUIRED";
    /// 403：要先改密码，引到现有的改密页。
    pub const PASSWORD_CHANGE_REQUIRED: &str = "PASSWORD_CHANGE_REQUIRED";
    /// 同一件事经 sidecar 改记后的码：DAB 转发的 403 + 4223 在
    /// `python/app/llm/proxy/auth_revoked.py::http_error_from_response` 里记成它（与宿主租约同码）。
    pub const CREDENTIAL_PASSWORD_CHANGE_REQUIRED: &str = "CREDENTIAL_PASSWORD_CHANGE_REQUIRED";
}

/// `error` 帧字段（`docs/events.md` §2.1）。
const CODE_FIELD: &str = "code";
const MESSAGE_FIELD: &str = "message";
/// 余额不足时 sidecar 的白名单投影（`python/app/llm/proxy/personal_balance.py`）。
const BALANCE_FIELD: &str = "personal_balance";
const CURRENCY_FIELD: &str = "currency";
/// 先看可用余额，没有再看余额；金额是元的十进制字符串，可能为负（欠款）。
const AMOUNT_FIELDS: [&str; 2] = ["available", "balance"];
/// 金额显示两位小数（UB 给 8 位，原样显示太长）。
const AMOUNT_DECIMALS: usize = 2;

const BALANCE_PLAIN: &str = "tui:chat.denied.balanceInsufficient";
const BALANCE_AMOUNT: &str = "tui:chat.denied.balanceInsufficientAmount";
const BALANCE_DEBT: &str = "tui:chat.denied.balanceInsufficientDebt";
/// 透支保护拦下时才有的两项（本次预计花费、可透支额度，元的十进制字符串，≥0）：
/// 两项都在才用，只有一项当没有（同图形版，error-codes §101）。
const ESTIMATE_FIELDS: [&str; 2] = ["estimated_cost", "overdraft_limit"];
const BALANCE_ESTIMATE: &str = "tui:chat.denied.balanceEstimate";

fn text<'a>(frame: &'a Value, key: &str) -> &'a str {
    frame.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn code(frame: &Value) -> &str {
    text(frame, CODE_FIELD).trim()
}

/// 不带金额的固定说法；不认识的码给 `None`。
fn fixed_key(code: &str) -> Option<&'static str> {
    Some(match code {
        codes::IMAGE_REQUEST_REJECTED => "chat:errors.codes.imageRequestRejected",
        codes::PERSONAL_CHAT_NOT_ENABLED => "tui:chat.denied.personalChatNotEnabled",
        codes::PERSONAL_BALANCE_INSUFFICIENT => BALANCE_PLAIN,
        codes::REAL_NAME_REQUIRED => "tui:chat.denied.realNameRequired",
        codes::NO_AVAILABLE_MODELS => "tui:chat.denied.noAvailableModels",
        codes::USER_NOT_USABLE | codes::USER_IDENTITY_REQUIRED => "tui:chat.denied.userNotUsable",
        codes::PASSWORD_CHANGE_REQUIRED | codes::CREDENTIAL_PASSWORD_CHANGE_REQUIRED => {
            "tui:chat.denied.passwordChangeRequired"
        }
        _ => return None,
    })
}

/// exec / ACP 的 turn_end 可能再次带来原文，只对带图拒绝替换它，其他错误保持原样。
pub fn image_hint(code: Option<&str>) -> Option<String> {
    code.filter(|value| *value == codes::IMAGE_REQUEST_REJECTED)
        .and_then(fixed_key)
        .map(t)
}

/// 金额按显示的小数位数四舍五入。不足半分的欠款（DAB 的 `"-0.00032400"`）收成 0：
/// 不然会写成「-0.00」、还走欠款的说法（同图形版 `entities/billing/money.ts::parseCents`）。
fn rounded(amount: f64) -> f64 {
    let scale = 10f64.powi(AMOUNT_DECIMALS as i32);
    let value = (amount * scale).round() / scale;
    if value.abs() < f64::EPSILON {
        0.0
    } else {
        value
    }
}

/// 余额投影里的金额：`(币种, 按两位小数收好的数值)`；缺币种、缺金额或不是数都给 `None`。
fn balance(frame: &Value) -> Option<(String, f64)> {
    let snapshot = frame.get(BALANCE_FIELD)?;
    let currency = text(snapshot, CURRENCY_FIELD).trim();
    if currency.is_empty() {
        return None;
    }
    let amount = AMOUNT_FIELDS
        .iter()
        .find_map(|key| text(snapshot, key).trim().parse::<f64>().ok())
        .filter(|value| value.is_finite())?;
    Some((currency.to_owned(), rounded(amount)))
}

fn money(currency: &str, amount: f64) -> String {
    format!("{currency} {amount:.prec$}", prec = AMOUNT_DECIMALS)
}

/// 透支保护的 `[本次预计, 可透支额度]`（已带币种、两位小数）；缺币种或缺任一项给 `None`。
fn estimate(frame: &Value) -> Option<[String; 2]> {
    let snapshot = frame.get(BALANCE_FIELD)?;
    let currency = text(snapshot, CURRENCY_FIELD).trim();
    if currency.is_empty() {
        return None;
    }
    let [cost, limit] = ESTIMATE_FIELDS.map(|key| {
        text(snapshot, key)
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|value| value.is_finite())
    });
    Some([
        money(currency, rounded(cost?)),
        money(currency, rounded(limit?)),
    ])
}

fn balance_message(frame: &Value) -> String {
    if let Some([cost, limit]) = estimate(frame) {
        return t!(BALANCE_ESTIMATE, estimate = cost, limit = limit);
    }
    let Some((currency, amount)) = balance(frame) else {
        return t(BALANCE_PLAIN);
    };
    let shown = money(&currency, amount);
    if amount < 0.0 {
        t!(BALANCE_DEBT, amount = shown)
    } else {
        t!(BALANCE_AMOUNT, amount = shown)
    }
}

/// `error` 帧在对话流里显示的话：认识的码换成和图形版同一套说法，其余照旧显示原文。
pub fn message(frame: &Value) -> String {
    match code(frame) {
        codes::PERSONAL_BALANCE_INSUFFICIENT => balance_message(frame),
        other => fixed_key(other).map_or_else(|| text(frame, MESSAGE_FIELD).to_owned(), t),
    }
}

/// 这一帧是不是「要先改密码」。StablEdge Me 没有改密（只剩单测用）。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn wants_password_change(frame: &Value) -> bool {
    matches!(
        code(frame),
        codes::PASSWORD_CHANGE_REQUIRED | codes::CREDENTIAL_PASSWORD_CHANGE_REQUIRED
    )
}

#[cfg(not(feature = "me"))]
impl App {
    /// 流里来了 `error` 帧：要先改密码时记下标志并开改密页（同 `auth_changed` 标志翻转）；
    /// 之后排队的话会被 `password_blocked` 挡住。显示交给对话流（[`message`]）。
    pub(crate) fn turn_denied(&mut self, frame: &Value) {
        if !wants_password_change(frame) || self.account.must_change_password {
            return;
        }
        self.account.must_change_password = true;
        if matches!(self.screen, Screen::Chat) {
            self.password_change_gate();
        }
    }
}

#[cfg(test)]
#[path = "turn_denial_tests.rs"]
mod tests;
