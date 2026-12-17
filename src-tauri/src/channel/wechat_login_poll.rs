//! 微信扫码的轮询状态机：服务端 8 个 status → 前端可见的 [`WechatQrState`]。
//!
//! 从 `wechat_login.rs` 按职责拆出（纯搬移）。
use super::wechat_login::{WechatQrPoll, WechatQrState, CHANNEL_WECHAT_QR_FAILED, FIXED_BASE_URL};
use super::wechat_login_http::get_json;
use super::wechat_login_session::{ConfirmedBot, WechatLoginSession};
use std::time::Instant;

/// 轮询一轮。服务端会 hold 住这个请求最多 ~35 秒，所以调用方不需要自己加间隔。
///
/// 网络超时不是错误：它就是"这段时间里什么都没发生"，照常回 `Waiting` 让前端再来一轮。
pub async fn poll(session: &mut WechatLoginSession) -> Result<WechatQrPoll, &'static str> {
    let mut endpoint = format!(
        "ilink/bot/get_qrcode_status?qrcode={}",
        urlencoding::encode(&session.qrcode)
    );
    if let Some(code) = session.verify_code.as_deref() {
        endpoint.push_str(&format!("&verify_code={}", urlencoding::encode(code)));
    }
    let Some(response) = get_json(&session.poll_base, &endpoint).await? else {
        return Ok(waiting());
    };
    let status = string_field(&response, "status").unwrap_or_default();
    match status.as_str() {
        "wait" => Ok(waiting()),
        "scaned" => {
            // 提交过配对码又回到 scaned，说明那个码被接受了；留着它会在下一轮被重发。
            session.verify_code = None;
            Ok(state(WechatQrState::Scanned))
        }
        "need_verifycode" => {
            // 再次收到就意味着上一个码是错的，清掉，否则会一直重发同一个错码。
            session.verify_code = None;
            Ok(state(WechatQrState::NeedVerifyCode))
        }
        "verify_code_blocked" => {
            session.verify_code = None;
            Ok(state(WechatQrState::VerifyCodeBlocked))
        }
        "scaned_but_redirect" => {
            if let Some(host) = string_field(&response, "redirect_host") {
                session.poll_base = format!("https://{host}");
            }
            // 对用户而言什么都没变——还是"已扫码，等确认"。
            Ok(state(WechatQrState::Scanned))
        }
        "binded_redirect" => Ok(state(WechatQrState::AlreadyBound)),
        "expired" => Ok(state(WechatQrState::Expired)),
        "confirmed" => {
            let bot = confirmed_bot(&response).ok_or(CHANNEL_WECHAT_QR_FAILED)?;
            let bot_id = bot.bot_id.clone();
            session.confirmed = Some(bot);
            session.confirmed_at = Some(Instant::now());
            Ok(WechatQrPoll {
                state: WechatQrState::Confirmed,
                bot_id: Some(bot_id),
            })
        }
        // 未知状态按"继续等"处理：服务端加了新状态不该让接入流程直接崩掉。但必须留下痕迹
        // ——这条日志是"人明明扫了码、界面却一直停在等待"唯一能查的线索。只记字段名和状态
        // 串：确认响应里带着 bot token，整包打出去等于把长期凭据写进日志。
        unknown => {
            tracing::warn!(
                status = unknown,
                fields = ?field_names(&response),
                "wechat qr poll returned a status we do not handle"
            );
            Ok(waiting())
        }
    }
}

/// 响应的顶层字段名。用于在不泄露任何值的前提下判断响应的形状（比如载荷是否被包了一层）。
fn field_names(value: &serde_json::Value) -> Vec<&str> {
    value
        .as_object()
        .map(|object| object.keys().map(String::as_str).collect())
        .unwrap_or_default()
}

fn confirmed_bot(response: &serde_json::Value) -> Option<ConfirmedBot> {
    let bot_id = string_field(response, "ilink_bot_id")?;
    let bot_token = string_field(response, "bot_token")?;
    Some(ConfirmedBot {
        bot_id,
        bot_token,
        // 服务端没给就退回固定域名；总比让连接器拿着空 base 起不来强。
        base_url: string_field(response, "baseurl").unwrap_or_else(|| FIXED_BASE_URL.to_owned()),
        user_id: string_field(response, "ilink_user_id").unwrap_or_default(),
    })
}

fn waiting() -> WechatQrPoll {
    state(WechatQrState::Waiting)
}

fn state(state: WechatQrState) -> WechatQrPoll {
    WechatQrPoll {
        state,
        bot_id: None,
    }
}

pub(super) fn string_field(value: &serde_json::Value, field: &str) -> Option<String> {
    value
        .get(field)
        .and_then(serde_json::Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_confirmed_response_carries_everything_the_connector_needs() {
        let bot = confirmed_bot(&serde_json::json!({
            "status": "confirmed",
            "bot_token": "tok",
            "ilink_bot_id": "b0f5@im.bot",
            "ilink_user_id": "o9cq@im.wechat",
            "baseurl": "https://idc.weixin.qq.com",
        }))
        .expect("confirmed payload");
        assert_eq!(bot.bot_id, "b0f5@im.bot");
        assert_eq!(bot.base_url, "https://idc.weixin.qq.com");
        // 扫码人直接进名单，否则用户接完还要再发一条消息才能用。
        assert_eq!(bot.user_id, "o9cq@im.wechat");
    }

    #[test]
    fn a_confirmation_without_a_bot_id_is_not_a_confirmation() {
        // 少了 bot id 就没有账号 id 可用，建出来的账号永远匹配不到入站消息。
        assert!(confirmed_bot(&serde_json::json!({"bot_token": "tok"})).is_none());
    }

    #[test]
    fn a_missing_baseurl_falls_back_to_the_fixed_host() {
        let bot = confirmed_bot(&serde_json::json!({
            "bot_token": "tok",
            "ilink_bot_id": "b@im.bot",
        }))
        .expect("confirmed payload");
        assert_eq!(bot.base_url, FIXED_BASE_URL);
    }
}
