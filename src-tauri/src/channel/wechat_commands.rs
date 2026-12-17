//! 微信扫码接入的四条命令：取码、轮询、取消、建号。
//!
//! 拆成四条而不是一条"登录并建号"，是因为轮询要由前端驱动（每一轮最长 35 秒，中间要能
//! 展示"已扫码 / 请输入配对码"并接收用户输入），而建号需要用户在同一屏里选好权限档。
//!
//! **bot token 永远不出宿主进程**：轮询确认后它先落在会话里，建号时直接写 keyring，前端
//! 从头到尾只看得到 bot id 与状态。实现在 [`super::qr_login_core`]，终端连接中心共用；
//! 这里只多做图形版独有的一步：把码画成 SVG。
use super::config::{ChannelConfig, RemotePermission};
use super::qr_login_core;
use super::wechat_login::{WechatQrPoll, CHANNEL_WECHAT_QR_FAILED};
use crate::commands::error::{CommandResult, SerializableError};
use crate::state::{AccountScopeToken, AppState};
use serde::Serialize;
use specta::Type;
use tauri::State;

#[derive(Debug, Clone, Serialize, Type)]
pub struct WechatQrCode {
    /// 这张码所属的会话。轮询与取消都要带上它。
    pub session_id: String,
    /// 画好的二维码，一段自包含的 SVG。
    pub svg: String,
}

/// 取一张新二维码并开始一次扫码会话；重复调用会丢弃上一张。
///
/// 二维码在宿主这边画完再交出去。服务端给的是一段**带登录 token 的链接**，让它进到前端就
/// 意味着它会出现在 DOM、React devtools 和任何一张随手截的图里；而前端要的本来也只是那张
/// 图。
#[tauri::command]
#[specta::specta]
pub async fn channel_wechat_qr_start(state: State<'_, AppState>) -> CommandResult<WechatQrCode> {
    let start = qr_login_core::start(&state).await?;
    let svg = render_qr(&start.content).ok_or_else(|| {
        SerializableError::retryable(CHANNEL_WECHAT_QR_FAILED, "Could not render the QR code")
    })?;
    Ok(WechatQrCode {
        session_id: start.session_id,
        svg,
    })
}

/// 文本 → 二维码 SVG，画法与个人充值付款码共用 `commands::qr_code`。
///
/// 深色用 `currentColor`、浅色用 `transparent`，这样同一张图在明暗两套主题下都扫得出来：
/// 二维码要的是**对比**，不是固定的黑白。
fn render_qr(content: &str) -> Option<String> {
    crate::commands::qr_code::render_qr_svg(content)
}

/// 轮询一轮扫码状态；`verify_code` 是用户抄进来的数字配对码（没有就传 `None`）。
///
/// 服务端会 hold 住这个请求最多 ~35 秒，所以前端拿到结果后可以立刻再调一次，不需要自己
/// 加轮询间隔。
#[tauri::command]
#[specta::specta]
pub async fn channel_wechat_qr_poll(
    state: State<'_, AppState>,
    session_id: String,
    verify_code: Option<String>,
) -> CommandResult<WechatQrPoll> {
    qr_login_core::poll(&state, &session_id, verify_code.as_deref()).await
}

/// 放弃这次扫码。凭据若已确认也一并丢掉——没建成账号的 token 留着没有用处。
///
/// 只取消自己那一次：一次过期的取码若能清掉当前会话，用户面前那张还没扫的码就会突然失效。
#[tauri::command]
#[specta::specta]
pub async fn channel_wechat_qr_cancel(
    state: State<'_, AppState>,
    session_id: String,
) -> CommandResult<()> {
    qr_login_core::cancel(&state, &session_id).await;
    Ok(())
}

/// 用刚扫到的凭据建账号（「添加账号」入口，以及重扫换号时用户选了「新增一张」）。
///
/// 已有卡片的重新扫码不走这里，走 `channel_wechat_account_reauthorize`：iLink 每次扫码都会
/// 换一个 bot id，按它匹配旧账号永远匹配不到。万一服务端回了一个已有的 bot id，也不新建重复
/// 账号，而是原位换凭据。
///
/// 扫码人被直接写进会话名单：其它渠道要"先发一条消息、再去设置页放行"，是因为用户看不到
/// 自己的 chat id；而扫码这条路服务端已经把扫码人的 id 一并给了我们，再让他去敲一次门是
/// 纯粹的多余步骤。
#[tauri::command]
#[specta::specta]
pub async fn channel_wechat_account_create(
    state: State<'_, AppState>,
    permission: RemotePermission,
    model_key: String,
    scope_token: AccountScopeToken,
) -> CommandResult<ChannelConfig> {
    qr_login_core::create_account(&state, None, permission, &model_key, &scope_token).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_qr_is_rendered_here_so_the_login_token_never_reaches_the_frontend() {
        let svg = render_qr("https://ilink.example/login?token=secret-token").expect("svg");
        assert!(svg.starts_with("<svg"));
        // 链接本身不该出现在交出去的那段 SVG 里。
        assert!(!svg.contains("secret-token"));
        // 明暗主题共用一张图：深色跟着文字色走。
        assert!(svg.contains("currentColor"));
    }
}
