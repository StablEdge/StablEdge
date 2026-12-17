//! 微信扫码授权的 HTTP 层：请求头、协议标识与长轮询的超时语义。
//!
//! 从 `wechat_login.rs` 按职责拆出（纯搬移）。协议标识（`iLink-App-Id` /
//! `iLink-App-ClientVersion` / `base_info.channel_version`）与连接器侧的
//! `connector_app/providers/wechat_api.py` 是**同一套常量的两份实现**，改任一处都要同步另一处。
use super::wechat_login::CHANNEL_WECHAT_QR_FAILED;
use std::time::Duration;

/// 官方客户端的应用标识。服务端按它区分接入方，不是可以自取的名字。
const APP_ID: &str = "bot";
/// `(major << 16) | (minor << 8) | patch`，对齐官方客户端 2.4.6。
///
/// 用它而不是本应用版本号：这是**协议兼容性声明**，服务端可能据此决定行为；填一个它没见
/// 过的数字，失败会发生在扫码之后、收消息之前，那时已经很难判断是版本还是权限的问题。
/// 我们是谁写在 `base_info.bot_agent` 里。
const CLIENT_VERSION: u32 = 132102;
const CHANNEL_VERSION: &str = "2.4.6";
const BOT_AGENT: &str = "StablEdge";
/// 服务端 hold 住轮询请求的时长；客户端要留出余量，否则每一轮都以超时收场。
const POLL_TIMEOUT: Duration = Duration::from_secs(40);
const CALL_TIMEOUT: Duration = Duration::from_secs(20);

pub(super) async fn post_json(
    base: &str,
    endpoint: &str,
    token: Option<&str>,
    mut body: serde_json::Value,
) -> Result<serde_json::Value, &'static str> {
    if let Some(object) = body.as_object_mut() {
        object.insert("base_info".into(), base_info());
    }
    let client = reqwest::Client::builder()
        .timeout(CALL_TIMEOUT)
        .build()
        .map_err(|_| CHANNEL_WECHAT_QR_FAILED)?;
    let mut request = client
        .post(join(base, endpoint))
        .header("content-type", "application/json")
        .header("AuthorizationType", "ilink_bot_token")
        .header("X-WECHAT-UIN", wechat_uin())
        .header("iLink-App-Id", APP_ID)
        .header("iLink-App-ClientVersion", CLIENT_VERSION.to_string())
        .json(&body);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = request.send().await.map_err(|error| {
        // 不记 URL/请求体：前者带 qrcode token，后者可能带 bot token。
        tracing::warn!(%error, "wechat qr request failed");
        CHANNEL_WECHAT_QR_FAILED
    })?;
    if !response.status().is_success() {
        tracing::warn!(status = %response.status(), "wechat qr request rejected");
        return Err(CHANNEL_WECHAT_QR_FAILED);
    }
    response
        .json::<serde_json::Value>()
        .await
        .map_err(|_| CHANNEL_WECHAT_QR_FAILED)
}

/// 轮询专用的 GET。返回 `None` 表示这一轮超时了（正常路径，不是错误）。
///
/// 它比 POST 少三个头：轮询发生在拿到 token **之前**，没有身份可声明。
pub(super) async fn get_json(
    base: &str,
    endpoint: &str,
) -> Result<Option<serde_json::Value>, &'static str> {
    let client = reqwest::Client::builder()
        .timeout(POLL_TIMEOUT)
        .build()
        .map_err(|_| CHANNEL_WECHAT_QR_FAILED)?;
    let response = client
        .get(join(base, endpoint))
        .header("iLink-App-Id", APP_ID)
        .header("iLink-App-ClientVersion", CLIENT_VERSION.to_string())
        .send()
        .await;
    let response = match response {
        Ok(response) => response,
        // 超时就是"这段时间里什么都没发生"，是长轮询的正常收尾。记一条是为了把它和
        // "服务端回了但我们没看懂"区分开——两者在界面上都是一动不动。
        Err(error) if error.is_timeout() => {
            tracing::debug!("wechat qr poll round timed out with no result");
            return Ok(None);
        }
        Err(error) => {
            tracing::warn!(%error, "wechat qr poll failed");
            return Err(CHANNEL_WECHAT_QR_FAILED);
        }
    };
    let http_status = response.status();
    if !http_status.is_success() {
        // 网关级 5xx（含 Cloudflare 524）在长轮询里很常见，按"这一轮没结果"处理。4xx 却是
        // 另一回事：那说明请求本身错了，再轮询多少次都不会变。两者都不该让接入直接失败，
        // 但后者不记下来就会表现成"永远停在等待扫码"。
        if http_status.is_client_error() && http_status != reqwest::StatusCode::REQUEST_TIMEOUT {
            tracing::warn!(status = %http_status, "wechat qr poll was rejected");
        }
        return Ok(None);
    }
    Ok(response.json::<serde_json::Value>().await.ok())
}

fn base_info() -> serde_json::Value {
    serde_json::json!({"channel_version": CHANNEL_VERSION, "bot_agent": BOT_AGENT})
}

/// `base64(十进制随机 uint32)`，与官方客户端同形状。
fn wechat_uin() -> String {
    use base64::Engine;
    let value: u32 = rand::random();
    base64::engine::general_purpose::STANDARD.encode(value.to_string())
}

fn join(base: &str, endpoint: &str) -> String {
    format!("{}/{}", base.trim_end_matches('/'), endpoint)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_uin_header_is_base64_of_a_decimal_number() {
        use base64::Engine;
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(wechat_uin())
            .expect("uin must be base64");
        let text = String::from_utf8(decoded).expect("uin must be ascii digits");
        assert!(text.chars().all(|c| c.is_ascii_digit()), "got {text}");
    }

    #[test]
    fn endpoints_join_without_doubling_the_slash() {
        assert_eq!(join("https://a.example/", "b/c"), "https://a.example/b/c");
        assert_eq!(join("https://a.example", "b/c"), "https://a.example/b/c");
    }
}
