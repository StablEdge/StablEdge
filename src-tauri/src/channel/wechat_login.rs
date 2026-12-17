//! 微信 ClawBot 扫码授权：宿主侧的状态机与 HTTP。
//!
//! 为什么扫码在宿主而不在连接器：这一步换来的是**长期 bot token**，它必须直接进 OS
//! keyring。连接器是这对进程里不可信的一半，凭据只在 `start` 帧里单向注入它的内存；让它
//! 去换 token 就等于让它先持有、再交给宿主——多出一段谁都验证不了的路。
//!
//! 二维码相关的两个请求恒定打 [`FIXED_BASE_URL`]，而**登录成功后的业务请求要换到服务端
//! 回的 `baseurl`**（就近接入点）。轮询过程中还可能收到一次 `scaned_but_redirect`，那是
//! 让轮询本身换机房，与业务 base 是两件事。
//!
//! 协议标识（`iLink-App-Id` / `iLink-App-ClientVersion` / `base_info.channel_version`）
//! 与连接器侧的 `connector_app/providers/wechat_api.py` 是**同一套常量的两份实现**：登录
//! 在宿主、收发在连接器，两个进程各自直连微信，没有能共享的运行时。改任一处都要同步另一
//! 处，否则表现为"扫码能过、收消息被拒"。
//!
//! 按职责拆分：这里只留取码入口与对外类型；会话暂存 / 过期 / 锁定在 `wechat_login_session`，
//! 轮询状态机在 `wechat_login_poll`，HTTP 在 `wechat_login_http`。对外路径经 re-export 不变。
use super::wechat_login_http::post_json;
use super::wechat_login_poll::string_field;
use super::wechat_login_session::SESSION_SEQ;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::atomic::Ordering;

pub use super::wechat_login_poll::poll;
pub use super::wechat_login_session::{ConfirmedBot, WechatLoginSession};

/// 取二维码与轮询状态恒定走这个域名，不随 `baseurl` 迁移。
pub(super) const FIXED_BASE_URL: &str = "https://ilinkai.weixin.qq.com";

pub const CHANNEL_WECHAT_QR_FAILED: &str = "CHANNEL_WECHAT_QR_FAILED";
pub const CHANNEL_WECHAT_NO_SESSION: &str = "CHANNEL_WECHAT_NO_SESSION";

/// 扫码进程对前端可见的状态。
///
/// 与服务端的 8 个 status 不是一一对应：`scaned_but_redirect` 只是换机房（对用户什么都
/// 没发生），在这里被吸收成 `Scanned`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum WechatQrState {
    /// 二维码已出，等人扫。
    Waiting,
    /// 已扫码，等手机上点确认。
    Scanned,
    /// 手机上出现了数字配对码，要用户抄进来。
    NeedVerifyCode,
    /// 配对码错太多次被限流；必须换一张二维码重来。
    VerifyCodeBlocked,
    /// 二维码过期，要重新取。
    Expired,
    /// 这个 bot 已经绑在本机上了，服务端不再下发新凭据。
    AlreadyBound,
    /// 成功，凭据已在宿主内存里等着建账号。
    Confirmed,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct WechatQrPoll {
    pub state: WechatQrState,
    /// 确认后的 bot id（也就是账号 id）；其余状态为空。
    pub bot_id: Option<String>,
}

/// 取一张新二维码，开一个新会话。
///
/// `known_tokens` 是本机已配好的微信账号凭据。带上它服务端才认得出"这个 bot 已经绑过
/// 你了"，从而回 `binded_redirect` 而不是又发一套凭证——重新授权时这是唯一能区分
/// "换绑"与"重复绑"的线索。
pub async fn start(
    known_tokens: Vec<String>,
) -> Result<(WechatLoginSession, String), &'static str> {
    let seq = SESSION_SEQ.fetch_add(1, Ordering::Relaxed);
    let body = serde_json::json!({"local_token_list": known_tokens});
    let response = post_json(
        FIXED_BASE_URL,
        "ilink/bot/get_bot_qrcode?bot_type=3",
        None,
        body,
    )
    .await?;
    let qrcode = string_field(&response, "qrcode").ok_or(CHANNEL_WECHAT_QR_FAILED)?;
    // 服务端给的是一段**链接文本**，不是图片；前端自己画成二维码。
    let image = string_field(&response, "qrcode_img_content").ok_or(CHANNEL_WECHAT_QR_FAILED)?;
    Ok((
        WechatLoginSession {
            id: uuid::Uuid::new_v4().to_string(),
            seq,
            qrcode,
            poll_base: FIXED_BASE_URL.to_owned(),
            verify_code: None,
            confirmed: None,
            confirmed_at: None,
            reserved_for: None,
        },
        image,
    ))
}
